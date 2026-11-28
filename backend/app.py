"""Stokvel Vault: identity, invite-only groups, and verified Fuji linkage.

Fiat conversion is display-only. On-chain balances/contributions/payouts are
read by the browser from Avalanche Fuji; this SQLite DB is not a money ledger.
"""
from __future__ import annotations
import hashlib
import os
import re
import secrets
import sqlite3
import time
from datetime import datetime, timezone
from pathlib import Path
from urllib.request import urlopen, Request as URLRequest
import json
from threading import Lock

from argon2 import PasswordHasher
from argon2.exceptions import VerifyMismatchError, VerificationError
from fastapi import FastAPI, HTTPException, Request, Response, Depends
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, field_validator, model_validator

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = Path(os.environ.get('SV_DATA_DIR', str(ROOT / 'data')))
DATA_DIR.mkdir(parents=True, exist_ok=True)
DB_PATH = DATA_DIR / 'stokvel.sqlite3'
CLIENT = ROOT / 'frontend'
DEPLOY_FILE = ROOT / 'blockchain' / 'deployment-fuji.json'
DEPLOY_FILE_V2 = ROOT / 'blockchain' / 'deployment-fuji-v2.json'
FUJI_RPC = os.environ.get('FUJI_RPC', 'https://api.avax-test.network/ext/bc/C/rpc')
CHAIN_ID = 43113
ADDRESS_RE = re.compile(r'^0x[a-fA-F0-9]{40}$')
TX_RE = re.compile(r'^0x[a-fA-F0-9]{64}$')
KEY_RE = re.compile(r'^0x[a-fA-F0-9]{64}$')
EMAIL_RE = re.compile(r'^[^\s@]+@[^\s@]+\.[^\s@]+$')
PH = PasswordHasher(time_cost=2, memory_cost=32768, parallelism=2)
SESSION_SECONDS = 7 * 86400
RATE_LOCK = Lock()
RATE_CACHE = {'at': 0.0, 'payload': None}
ATTEMPTS = {}
APP = FastAPI(title='Stokvel Vault API', docs_url='/api/docs')


def connect():
    cx = sqlite3.connect(DB_PATH, timeout=15)
    cx.row_factory = sqlite3.Row
    cx.execute('PRAGMA foreign_keys=ON')
    cx.execute('PRAGMA busy_timeout=5000')
    return cx


def init_db():
    with connect() as db:
        db.execute('PRAGMA journal_mode=WAL')
        db.executescript('''
          CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
            password_hash TEXT NOT NULL, wallet TEXT UNIQUE, created_at TEXT NOT NULL
          );
          CREATE TABLE IF NOT EXISTS sessions (
            token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            csrf TEXT NOT NULL, expires INTEGER NOT NULL
          );
          CREATE TABLE IF NOT EXISTS wallet_challenges (
            user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
            wallet TEXT NOT NULL, message TEXT NOT NULL, expires INTEGER NOT NULL
          );
          CREATE TABLE IF NOT EXISTS groups (
            id INTEGER PRIMARY KEY, owner_id INTEGER NOT NULL REFERENCES users(id),
            name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
            threshold INTEGER NOT NULL, chain_key TEXT NOT NULL UNIQUE,
            chain_block INTEGER, chain_tx TEXT, status TEXT NOT NULL DEFAULT 'draft',
            created_at TEXT NOT NULL
          );
          CREATE TABLE IF NOT EXISTS memberships (
            group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            chain_active INTEGER NOT NULL DEFAULT 0, activation_tx TEXT,
            created_at TEXT NOT NULL, PRIMARY KEY(group_id, user_id)
          );
          CREATE TABLE IF NOT EXISTS invitations (
            code_hash TEXT PRIMARY KEY, group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
            created_by INTEGER NOT NULL REFERENCES users(id), max_uses INTEGER NOT NULL DEFAULT 10,
            used INTEGER NOT NULL DEFAULT 0, expires INTEGER NOT NULL
          );
        ''')
        # Non-destructive schema migration for existing V1 groups.
        cols = {row['name'] for row in db.execute('PRAGMA table_info(groups)').fetchall()}
        for col, definition in (
            ('contract_version', 'INTEGER NOT NULL DEFAULT 1'),
            ('stokvel_type', 'INTEGER NOT NULL DEFAULT -1'),
            ('first_payout_at', 'INTEGER NOT NULL DEFAULT 0'),
            ('rotation_interval', 'INTEGER NOT NULL DEFAULT 0'),
            ('max_payout_bps', 'INTEGER NOT NULL DEFAULT 10000'),
        ):
            if col not in cols:
                db.execute(f'ALTER TABLE groups ADD COLUMN {col} {definition}')


init_db()


def now():
    return datetime.now(timezone.utc).isoformat()


def sha(value):
    return hashlib.sha256(value.encode()).hexdigest()


def error(code, detail):
    raise HTTPException(code, detail)


def safe_user(row):
    return {'id': row['id'], 'email': row['email'], 'name': row['name'], 'wallet': row['wallet']}


def current_user(request: Request):
    token = request.cookies.get('sv_session', '')
    if not token:
        error(401, 'Sign in to continue')
    with connect() as cx:
        row = cx.execute('SELECT u.*, s.csrf FROM sessions s JOIN users u ON s.user_id=u.id WHERE s.token_hash=? AND s.expires>?', (sha(token),int(time.time()))).fetchone()
    if not row:
        error(401, 'Session expired. Please log in again.')
    if request.method not in ('GET', 'HEAD', 'OPTIONS') and request.headers.get('X-CSRF-Token') != row['csrf']:
        error(403, 'Refresh the page and retry')
    return row


def set_auth_cookie(response: Response, user_id: int):
    token = secrets.token_urlsafe(38)
    csrf = secrets.token_urlsafe(32)
    with connect() as cx:
        cx.execute('DELETE FROM sessions WHERE expires<?', (int(time.time()),))
        cx.execute('INSERT INTO sessions(token_hash,user_id,csrf,expires) VALUES(?,?,?,?)', (sha(token),user_id,csrf,int(time.time())+SESSION_SECONDS))
    response.set_cookie('sv_session',token,httponly=True,samesite='lax',secure=os.environ.get('SV_COOKIE_SECURE','0')=='1',max_age=SESSION_SECONDS,path='/')
    return csrf


class Register(BaseModel):
    name: str = Field(min_length=2,max_length=60)
    email: str = Field(min_length=5,max_length=190)
    password: str = Field(min_length=10,max_length=128)

    @field_validator('email')
    @classmethod
    def valid_email(cls, v):
        if not EMAIL_RE.fullmatch(v.strip().lower()): raise ValueError('Enter a valid email')
        return v.strip().lower()

class Login(BaseModel):
    email: str
    password: str

class WalletLink(BaseModel):
    wallet: str
    signature: str | None = None
    @field_validator('wallet')
    @classmethod
    def valid_address(cls, v):
        if not ADDRESS_RE.fullmatch(v): raise ValueError('Invalid EVM wallet')
        return v.lower()

class GroupNew(BaseModel):
    name: str = Field(min_length=2,max_length=64)
    description: str = Field(default='',max_length=180)
    threshold: int = Field(ge=2,le=20)
    stokvel_type: int = Field(ge=0, le=3)  # 0 rotating, 1 savings, 2 emergency, 3 investment
    first_payout_at: int = Field(default=0, ge=0, le=4102444800)
    rotation_interval: int = Field(default=0, ge=0, le=31536000)
    max_payout_bps: int = Field(ge=1,le=10000)

    @model_validator(mode='after')
    def validate_rules(self):
        if self.stokvel_type == 2:
            if self.first_payout_at or self.rotation_interval:
                raise ValueError('Emergency stokvels cannot have a time lock or rotation')
        else:
            if self.first_payout_at <= int(time.time()) + 60:
                raise ValueError('Choose a future first payout / unlock date')
            if self.stokvel_type == 0 and self.rotation_interval < 86400:
                raise ValueError('Rotating stokvel interval must be at least one day')
            if self.stokvel_type != 0 and self.rotation_interval:
                raise ValueError('Only rotating stokvels can have an interval')
        return self

class InviteNew(BaseModel):
    max_uses: int = Field(default=10,ge=1,le=50)
    days_valid: int = Field(default=7,ge=1,le=30)

class InviteJoin(BaseModel):
    code: str = Field(min_length=6,max_length=100)

class TxConfirm(BaseModel):
    tx_hash: str
    @field_validator('tx_hash')
    @classmethod
    def valid_tx(cls,v):
        if not TX_RE.fullmatch(v): raise ValueError('Invalid transaction hash')
        return v.lower()


def group_access(group_id, u):
    with connect() as cx:
        group = cx.execute('SELECT g.*,m.chain_active FROM groups g JOIN memberships m ON m.group_id=g.id WHERE g.id=? AND m.user_id=?', (group_id,u['id'])).fetchone()
    if not group: error(404,'Group not found or access not permitted')
    return group


def is_owner(group,u):
    if group['owner_id'] != u['id']: error(403,'Only the group creator can do that')


def group_obj(g):
    return {'id':g['id'],'name':g['name'],'description':g['description'],'threshold':g['threshold'],
            'chain_key':g['chain_key'],'chain_block':g['chain_block'],'chain_tx':g['chain_tx'],
            'status':g['status'],'owner_id':g['owner_id'],'chain_active':bool(g['chain_active']),
            'contract_version':g['contract_version'], 'stokvel_type':g['stokvel_type'],
            'first_payout_at':g['first_payout_at'], 'rotation_interval':g['rotation_interval'],
            'max_payout_bps':g['max_payout_bps'], 'created_at':g['created_at']}


def contract_address(version=1):
    """V1 address remains unchanged; V2 is independently configurable."""
    v2 = int(version) == 2
    env_name = 'FUJI_V2_CONTRACT_ADDRESS' if v2 else 'FUJI_CONTRACT_ADDRESS'
    env = os.environ.get(env_name, '').strip()
    if env and ADDRESS_RE.fullmatch(env): return env
    path = DEPLOY_FILE_V2 if v2 else DEPLOY_FILE
    if path.exists():
        try:
            data=json.loads(path.read_text(encoding='utf8'))
            if data.get('chainId') == CHAIN_ID and ADDRESS_RE.fullmatch(data.get('address','')):
                return data['address']
        except (json.JSONDecodeError, OSError): pass
    return ''


def chain_contract(version=1):
    address=contract_address(version)
    if not address: error(409, 'Deploy the V2 contract on Fuji first' if int(version)==2 else 'Deploy the Fuji smart contract first')
    try:
        from web3 import Web3
        from eth_utils import keccak
    except ImportError:
        error(503,'Python blockchain dependency unavailable: install requirements')
    web3=Web3(Web3.HTTPProvider(FUJI_RPC,request_kwargs={'timeout':16}))
    try:
        if web3.eth.chain_id != CHAIN_ID: error(503,'Wrong blockchain: expected Avalanche Fuji 43113')
        if not web3.eth.get_code(Web3.to_checksum_address(address)):
            error(503,'Contract not deployed at configured address')
    except HTTPException: raise
    except Exception as exc: error(503,'Fuji RPC temporarily unavailable: '+str(exc)[:110])
    return web3, Web3.to_checksum_address(address), keccak


def verified_event(tx_hash, event_signature, group_key, actor=None, member=None, contract_version=1):
    """Only accept a successful Fuji receipt emitted by the expected V1/V2 contract."""
    web3,address,keccak=chain_contract(contract_version)
    try:
        receipt=web3.eth.get_transaction_receipt(tx_hash)
        if receipt['status'] != 1: error(400,'Transaction reverted')
        if str(receipt['to']).lower() != address.lower(): error(400,'Transaction was sent to another contract')
        tx=web3.eth.get_transaction(tx_hash)
        if actor and str(tx['from']).lower() != actor.lower(): error(400,'Wrong transaction signer')
        event_topic='0x'+keccak(text=event_signature).hex().removeprefix('0x')
        for log in receipt['logs']:
            topics=log['topics']
            if str(log['address']).lower()!=address.lower() or len(topics)<2: continue
            if '0x'+topics[0].hex().removeprefix('0x') != event_topic: continue
            if '0x'+topics[1].hex().removeprefix('0x') != group_key.lower(): continue
            if member and (len(topics)<3 or '0x'+topics[2].hex()[-40:] != member.lower()): continue
            return {'block':receipt['blockNumber'],'tx':tx_hash}
        error(400,'Required group event not found in confirmed transaction')
    except HTTPException: raise
    except Exception as exc: error(503,'Could not verify confirmed transaction on Fuji: '+str(exc)[:150])


@APP.get('/api/health')
def health(): return {'ok':True,'chain_id':CHAIN_ID,'db':'sqlite','mode':'multi-user'}

@APP.get('/api/config')
def config(): return {'chain_id':CHAIN_ID,'rpc':FUJI_RPC,'contract_address':contract_address(1), 'v2_contract_address':contract_address(2), 'explorer':'https://testnet.snowtrace.io','testnet_only':True}

@APP.post('/api/auth/register')
def register(payload:Register,response:Response):
    name=payload.name.strip()
    if len(name)<2: error(400,'Enter your name')
    with connect() as cx:
        if cx.execute('SELECT 1 FROM users WHERE email=?',(payload.email,)).fetchone(): error(409,'Email already registered')
        cur=cx.execute('INSERT INTO users(email,name,password_hash,created_at) VALUES(?,?,?,?)',(payload.email,name,PH.hash(payload.password),now()))
        uid=cur.lastrowid
    csrf=set_auth_cookie(response,uid)
    return {'user':{'id':uid,'email':payload.email,'name':name,'wallet':None},'csrf':csrf}

@APP.post('/api/auth/login')
def login(payload:Login,response:Response):
    email=payload.email.strip().lower()
    key=email
    with RATE_LOCK:
        recent=[t for t in ATTEMPTS.get(key,[]) if time.time()-t<600]
        if len(recent)>=12: error(429,'Too many attempts; try later')
        ATTEMPTS[key]=recent
    with connect() as cx: u=cx.execute('SELECT * FROM users WHERE email=?',(email,)).fetchone()
    try:
        if not u: raise VerifyMismatchError()
        PH.verify(u['password_hash'],payload.password)
    except (VerifyMismatchError,VerificationError):
        with RATE_LOCK: ATTEMPTS[key].append(time.time())
        error(401,'Incorrect email or password')
    with RATE_LOCK: ATTEMPTS.pop(key,None)
    csrf=set_auth_cookie(response,u['id'])
    return {'user':safe_user(u),'csrf':csrf}

@APP.get('/api/auth/me')
def me(request:Request):
    u=current_user(request)
    return {'user':safe_user(u),'csrf':u['csrf']}

@APP.post('/api/auth/logout')
def logout(request:Request,response:Response,u=Depends(current_user)):
    token=request.cookies.get('sv_session','')
    with connect() as cx: cx.execute('DELETE FROM sessions WHERE token_hash=?',(sha(token),))
    response.delete_cookie('sv_session',path='/')
    return {'ok':True}

@APP.post('/api/wallet/challenge')
def wallet_challenge(body:WalletLink,u=Depends(current_user)):
    if u['wallet'] and u['wallet'].lower()!=body.wallet: error(409,'Account already linked to a different wallet')
    nonce=secrets.token_urlsafe(22)
    expiry=int(time.time())+300
    message=f'Stokvel Vault wallet verification\nAccount: {u["email"]}\nWallet: {body.wallet}\nChain: Avalanche Fuji (43113)\nNonce: {nonce}\nExpires: {expiry}\nThis signature does not transfer funds.'
    with connect() as cx:
        cx.execute('INSERT INTO wallet_challenges(user_id,wallet,message,expires) VALUES(?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET wallet=excluded.wallet,message=excluded.message,expires=excluded.expires',(u['id'],body.wallet,message,expiry))
    return {'message':message,'expires':expiry}

@APP.post('/api/wallet/verify')
def wallet_verify(body:WalletLink,u=Depends(current_user)):
    if not body.signature: error(400,'Signature required')
    with connect() as cx:
        challenge=cx.execute('SELECT * FROM wallet_challenges WHERE user_id=?',(u['id'],)).fetchone()
        if not challenge or challenge['expires']<int(time.time()) or challenge['wallet']!=body.wallet: error(400,'Wallet challenge expired, request a new one')
    try:
        from eth_account import Account
        from eth_account.messages import encode_defunct
        signer=Account.recover_message(encode_defunct(text=challenge['message']),signature=body.signature).lower()
    except ImportError: error(503,'Install Python requirements for wallet verification')
    except Exception: error(400,'Signature verification failed')
    if signer!=body.wallet: error(400,'Signature does not match selected wallet')
    with connect() as cx:
        try: cx.execute('UPDATE users SET wallet=? WHERE id=?',(body.wallet,u['id']))
        except sqlite3.IntegrityError: error(409,'This wallet is linked to another account')
        cx.execute('DELETE FROM wallet_challenges WHERE user_id=?',(u['id'],))
        user=cx.execute('SELECT * FROM users WHERE id=?',(u['id'],)).fetchone()
    return {'user':safe_user(user)}

@APP.get('/api/groups')
def list_groups(u=Depends(current_user)):
    with connect() as cx:
        groups=cx.execute('SELECT g.*,m.chain_active FROM groups g JOIN memberships m ON m.group_id=g.id WHERE m.user_id=? ORDER BY g.id DESC',(u['id'],)).fetchall()
    return [group_obj(x) for x in groups]

@APP.post('/api/groups')
def new_group(body:GroupNew,u=Depends(current_user)):
    if not u['wallet']: error(409,'Connect and verify your test wallet first')
    name=body.name.strip()
    if len(name)<2: error(400,'Group name too short')
    group_key='0x'+secrets.token_hex(32)
    with connect() as cx:
        cur=cx.execute('''INSERT INTO groups(owner_id,name,description,threshold,chain_key,created_at,
            contract_version,stokvel_type,first_payout_at,rotation_interval,max_payout_bps)
            VALUES(?,?,?,?,?,?,?,?,?,?,?)''',
            (u['id'],name,body.description.strip(),body.threshold,group_key,now(),2,
             body.stokvel_type,body.first_payout_at,body.rotation_interval,body.max_payout_bps))
        group_id=cur.lastrowid
        cx.execute('INSERT INTO memberships(group_id,user_id,created_at) VALUES(?,?,?)',(group_id,u['id'],now()))
    return {'id':group_id,'chain_key':group_key,'status':'draft'}

@APP.get('/api/groups/{group_id}')
def read_group(group_id:int,u=Depends(current_user)):
    g=group_access(group_id,u)
    with connect() as cx:
        members=cx.execute('SELECT u.id,u.name,u.wallet,m.chain_active,m.created_at FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.group_id=? ORDER BY m.created_at',(group_id,)).fetchall()
    return {**group_obj(g),'members':[{'id':m['id'],'name':m['name'],'wallet':m['wallet'],'chain_active':bool(m['chain_active'])} for m in members]}

@APP.post('/api/groups/{group_id}/publish')
def publish(group_id:int,body:TxConfirm,u=Depends(current_user)):
    g=group_access(group_id,u); is_owner(g,u)
    if g['status']!='draft': error(409,'Group is already published')
    if not u['wallet']: error(409,'Connect wallet first')
    version=int(g['contract_version'])
    sig = ('GroupCreated(bytes32,address,uint8,uint256,uint64,uint64,uint16)'
           if version==2 else 'GroupCreated(bytes32,address,uint256)')
    proof=verified_event(body.tx_hash,sig,g['chain_key'],actor=u['wallet'],contract_version=version)
    web3,address,_=chain_contract(version)
    group_abi=[{'inputs':[{'name':'key','type':'bytes32'}],'name':'getGroup',
               'outputs':[{'type':'address'},{'type':'uint256'},{'type':'uint256'},
                          {'type':'uint256'},{'type':'uint256'},{'type':'bool'}],
               'stateMutability':'view','type':'function'}]
    rules_abi=[{'inputs':[{'name':'key','type':'bytes32'}],'name':'getGroupRules',
                'outputs':[{'type':'uint8'},{'type':'uint64'},{'type':'uint64'},
                           {'type':'uint16'},{'type':'uint256'},{'type':'bool'}],
                'stateMutability':'view','type':'function'}]
    c=web3.eth.contract(address=address,abi=group_abi+(rules_abi if version==2 else []))
    try:
        key=bytes.fromhex(g['chain_key'][2:])
        info=c.functions.getGroup(key).call()
        if not info[5] or str(info[0]).lower()!=u['wallet'].lower() or int(info[2])!=g['threshold']:
            error(400,'On-chain group owner or threshold differs from saved group')
        if version==2:
            rules=c.functions.getGroupRules(key).call()
            if (int(rules[0]),int(rules[1]),int(rules[2]),int(rules[3])) != (
                int(g['stokvel_type']),int(g['first_payout_at']),
                int(g['rotation_interval']),int(g['max_payout_bps'])):
                error(400,'On-chain payout rules differ from saved group')
    except HTTPException: raise
    except Exception as exc: error(503,'Could not check on-chain group: '+str(exc)[:100])
    with connect() as cx:
        cx.execute('UPDATE groups SET status=?,chain_block=?,chain_tx=? WHERE id=?',
                   ('active',proof['block'],body.tx_hash,group_id))
        cx.execute('UPDATE memberships SET chain_active=1,activation_tx=? WHERE group_id=? AND user_id=?',
                   (body.tx_hash,group_id,u['id']))
    return {'ok':True,'block':proof['block']}

@APP.post('/api/groups/{group_id}/invitations')
def invite(group_id:int,body:InviteNew,u=Depends(current_user)):
    g=group_access(group_id,u); is_owner(g,u)
    code=secrets.token_urlsafe(18)
    with connect() as cx:
        cx.execute('INSERT INTO invitations(code_hash,group_id,created_by,max_uses,expires) VALUES(?,?,?,?,?)',(sha(code),group_id,u['id'],body.max_uses,int(time.time())+body.days_valid*86400))
    return {'code':code,'expires_in_days':body.days_valid,'max_uses':body.max_uses}

@APP.post('/api/invitations/join')
def join(body:InviteJoin,u=Depends(current_user)):
    if not u['wallet']: error(409,'Connect and verify your test wallet before joining')
    with connect() as cx:
        invitation=cx.execute('SELECT * FROM invitations WHERE code_hash=?',(sha(body.code.strip()),)).fetchone()
        if not invitation or invitation['expires']<int(time.time()) or invitation['used']>=invitation['max_uses']:
            error(404,'Invitation invalid, expired, or fully used')
        g=cx.execute('SELECT id FROM groups WHERE id=?',(invitation['group_id'],)).fetchone()
        already=cx.execute('SELECT 1 FROM memberships WHERE group_id=? AND user_id=?',(g['id'],u['id'])).fetchone()
        if already: return {'group_id':g['id'],'already_member':True}
        count=cx.execute('SELECT COUNT(*) AS n FROM memberships WHERE group_id=?',(g['id'],)).fetchone()['n']
        if count>=20: error(409,'This group has reached the 20-member demo limit')
        cx.execute('INSERT INTO memberships(group_id,user_id,created_at) VALUES(?,?,?)',(g['id'],u['id'],now()))
        cx.execute('UPDATE invitations SET used=used+1 WHERE code_hash=?',(sha(body.code.strip()),))
    return {'group_id':g['id'],'onchain_pending':True}

@APP.post('/api/groups/{group_id}/members/{member_id}/activate')
def activate(group_id:int,member_id:int,body:TxConfirm,u=Depends(current_user)):
    g=group_access(group_id,u); is_owner(g,u)
    if g['status']!='active': error(409,'Publish group on Fuji first')
    with connect() as cx:
        member=cx.execute('SELECT u.wallet,m.chain_active FROM memberships m JOIN users u ON m.user_id=u.id WHERE m.group_id=? AND m.user_id=?',(group_id,member_id)).fetchone()
    if not member or not member['wallet']: error(400,'Member has no linked wallet')
    proof=verified_event(body.tx_hash,'MemberAdded(bytes32,address)',g['chain_key'],actor=u['wallet'],member=member['wallet'],contract_version=g['contract_version'])
    with connect() as cx:
        cx.execute('UPDATE memberships SET chain_active=1,activation_tx=? WHERE group_id=? AND user_id=?',(body.tx_hash,group_id,member_id))
    return {'ok':True,'block':proof['block']}

@APP.get('/api/rate')
def rate():
    with RATE_LOCK:
        if RATE_CACHE['payload'] and time.time()-RATE_CACHE['at']<600: return RATE_CACHE['payload']
    urls=[('CoinGecko','https://api.coingecko.com/api/v3/simple/price?ids=avalanche-2&vs_currencies=zar'),('CryptoCompare','https://min-api.cryptocompare.com/data/price?fsym=AVAX&tsyms=ZAR')]
    for source,url in urls:
        try:
            req=URLRequest(url,headers={'User-Agent':'Mozilla/5.0','Accept':'application/json'})
            with urlopen(req,timeout=10) as res: raw=json.load(res)
            value=raw.get('avalanche-2',{}).get('zar') if source=='CoinGecko' else raw.get('ZAR')
            value=float(value)
            if value<=0 or value>1e7: continue
            payload={'available':True,'zar_per_avax':value,'source':source,'as_of':now(),'disclaimer':'Mainnet AVAX market reference only; Fuji test AVAX has no monetary value.'}
            with RATE_LOCK: RATE_CACHE.update(at=time.time(),payload=payload)
            return payload
        except Exception: continue
    return {'available':False,'zar_per_avax':None,'source':None,'as_of':None,'disclaimer':'Live market quote unavailable. Enter an AVAX test amount manually.'}

APP.mount('/assets', StaticFiles(directory=CLIENT/'assets'),name='assets')
@APP.get('/')
def index():return FileResponse(CLIENT/'index.html')
@APP.get('/styles.css')
def css():return FileResponse(CLIENT/'styles.css',media_type='text/css')
@APP.get('/app.js')
def js():return FileResponse(CLIENT/'app.js',media_type='text/javascript')
@APP.get('/chain.js')
def chainjs():return FileResponse(CLIENT/'chain.js',media_type='text/javascript')

app=APP
