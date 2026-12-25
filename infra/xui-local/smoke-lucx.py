import json,urllib.request as u,subprocess,re,time,base64,secrets,uuid
from contextlib import suppress
api='http://127.0.0.1:2053/panel/api/'
raw=subprocess.check_output(['./x-ui','setting','-getApiToken=true','-tokenScope=admin','-tokenName=test'],text=True,stderr=subprocess.DEVNULL)
token=re.search(r'^apiToken: (\S+)',raw,re.M)[1]
def call(p,b=None):
 r=u.Request(api+p,None if b is None else json.dumps(b).encode(),{'Authorization':'Bearer '+token,'Content-Type':'application/json'})
 data=json.load(u.urlopen(r,timeout=4))
 if not data['success']:raise ValueError(p)
 return data.get('obj')
proc=subprocess.Popen(['./x-ui'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
for i in range(40):
 with suppress(Exception):
  status=call('server/status');break
 time.sleep(.25)
print(status['panelVersion'],bool(status.get('panelGuid')))
key=lambda:base64.b64encode(secrets.token_bytes(32)).decode()
for proto,port,settings in [('awg',51820,dict(awgVersion='3.1',privateKey=key(),headerProtectionKey=key(),address='10.1.0.1/24',randomTrailers=True,disableCookies=True)),('csqtt',46000,dict(password=secrets.token_hex(),webPass=secrets.token_hex(),subHost='example.invalid'))]:
 try:
  call('inbounds/add',dict(enable=True,remark=proto,port=port,protocol=proto,settings=dict(settings,clients=[]),streamSettings={},sniffing={'enabled':False}))
  row=lambda:next(r for r in call('inbounds/list') if r['protocol']==proto)
  iid=row()['id'];print(proto)
  client=dict(id=str(uuid.uuid4()),email='portal-'+secrets.token_hex(16),enable=True,subId=secrets.token_hex(16))
  call('clients/add',dict(client=client,inboundIds=[iid]))
  if True:
   for path in ['clients/list']:
    try:
     obj=call(path);obj=obj[0] if isinstance(obj,list) else obj;print(path.split('/')[1],[k for k in obj if 'enabl' in k.lower()],bool(obj.get('privateKey')),obj.get('inboundIds'),obj.get('uuid')==client['id'],obj.get('subId')==client['subId'])
    except Exception as e:print(type(e).__name__)
   call('clients/bulkDel',dict(emails=[client['email']],keepTraffic=False));print('removed',not call('clients/list'));continue
  c=row()['settings']['clients'][0];print(list(c),[k for k in client if c.get(k)==client[k]])
  if proto=='awg':
   conf=u.urlopen('http://127.0.0.1:2096/awg/'+client['subId']).read().decode();print([l.split(' = ')[0] for l in conf.splitlines() if ' = ' in l and l.split(' = ')[0].isalnum()],c.get('privateKey','missing') in conf)
  call('clients/bulkDel',dict(emails=[client['email']],keepTraffic=False));print('removed',not row()['settings']['clients'])
 except Exception as e: print(proto,type(e).__name__,str(e) if type(e)==ValueError else getattr(e,'code',None))
proc.terminate()
