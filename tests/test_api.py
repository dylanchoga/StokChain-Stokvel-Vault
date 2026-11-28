"""Local tests for real SQLite account/group isolation without touching Fuji."""
import os
from pathlib import Path
import sys
import pytest
from fastapi.testclient import TestClient

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from backend import app as mod

@pytest.fixture
def clients(tmp_path,monkeypatch):
    monkeypatch.setattr(mod,'DB_PATH',tmp_path/'stokvel.sqlite3')
    mod.init_db()
    a=TestClient(mod.APP)
    b=TestClient(mod.APP)
    return a,b

def register(client,name,email):
    r=client.post('/api/auth/register',json={'name':name,'email':email,'password':'long-password-2026'})
    assert r.status_code==200,r.text
    assert r.json()['user']['wallet'] is None
    return r.json()['csrf']

def test_fresh_empty_private_and_secure(clients):
    a,b=clients
    assert a.get('/api/health').json()['chain_id']==43113
    assert 'Stokvel Vault' in a.get('/').text
    assert a.get('/api/groups').status_code==401
    csrf=register(a,'User One','first@example.test')
    assert a.get('/api/groups').json()==[]
    assert a.post('/api/groups',json={'name':'Private Group','threshold':2}).status_code==403
    assert a.post('/api/groups',headers={'X-CSRF-Token':csrf},json={'name':'Private Group','threshold':2}).status_code==409
    assert b.get('/api/groups').status_code==401
    csrf_b=register(b,'User Two','second@example.test')
    assert b.get('/api/groups').json()==[]
    assert a.get('/api/auth/me').json()['user']['name']=='User One'
    assert b.get('/api/auth/me').json()['user']['name']=='User Two'


def test_invite_only_groups_and_member_privacy(clients):
    a,b=clients
    ca=register(a,'Owner Test','owner@example.test')
    cb=register(b,'Guest Test','guest@example.test')
    # Simulate already *verified* wallet links in this one offchain test only.
    # Never a substitute for testing actual EIP-191 signature verification on Fuji.
    with mod.connect() as cx:
        cx.execute('UPDATE users SET wallet=? WHERE email=?',('0x'+'1'*40,'owner@example.test'))
        cx.execute('UPDATE users SET wallet=? WHERE email=?',('0x'+'2'*40,'guest@example.test'))
    g=a.post('/api/groups',headers={'X-CSRF-Token':ca},json={'name':'Neighbors Savings','threshold':2})
    assert g.status_code==200,g.text
    gid=g.json()['id']
    assert a.get(f'/api/groups/{gid}').status_code==200
    assert b.get(f'/api/groups/{gid}').status_code==404
    assert b.get('/api/groups').json()==[]
    inv=a.post(f'/api/groups/{gid}/invitations',headers={'X-CSRF-Token':ca},json={'max_uses':1,'days_valid':2})
    assert inv.status_code==200
    code=inv.json()['code']
    assert a.get(f'/api/groups/{gid}').json()['members'][0]['name']=='Owner Test'
    j=b.post('/api/invitations/join',headers={'X-CSRF-Token':cb},json={'code':code})
    assert j.status_code==200,j.text
    assert b.get(f'/api/groups/{gid}').json()['members'][1]['name']=='Guest Test'
    assert b.get(f'/api/groups/{gid}').json()['members'][1]['chain_active']==False
    assert b.post(f'/api/groups/{gid}/invitations',headers={'X-CSRF-Token':cb},json={'max_uses':1,'days_valid':2}).status_code==403
    assert a.get('/api/groups').json()[0]['status']=='draft'
    assert b.get('/api/groups').json()[0]['status']=='draft'
    assert 'Alice' not in a.get('/').text
    assert '0.90 AVAX' not in a.get('/').text


def test_csrf_and_logout(clients):
    a,_=clients
    csrf=register(a,'Test Person','person@example.test')
    assert a.post('/api/auth/logout',headers={'X-CSRF-Token':'invalid'}).status_code==403
    assert a.post('/api/auth/logout',headers={'X-CSRF-Token':csrf}).status_code==200
    assert a.get('/api/auth/me').status_code==401


def test_asset_loads(clients):
    a,_=clients
    assert a.get('/styles.css').status_code==200
    assert a.get('/app.js').status_code==200
    assert a.get('/chain.js').status_code==200
    assert a.get('/assets/community.jpg').status_code==200
