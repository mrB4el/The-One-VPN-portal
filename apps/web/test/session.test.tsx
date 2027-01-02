// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import App from '../src/App';

let root: ReturnType<typeof createRoot>;
const host = document.createElement('div');
let reads = 0;
let expired = false;
const click = async (label: string) => {
  const button = [...host.querySelectorAll('button')].find(b => b.textContent === label)!;
  await act(async () => button.click());
};
const setInput = (input: HTMLInputElement, value: string) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
};
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(navigator,'language','get').mockReturnValue('ru');
  vi.stubGlobal('matchMedia', () => ({matches:false,addEventListener(){},removeEventListener(){}}));
  reads = 0;
  expired = false;
  history.replaceState(null, '', '/#/me');
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.endsWith('/auth/logout')) return Response.json({error:{code:'CSRF_FAILED',message:'Rejected'}},{status:403});
    if (url.endsWith('/api/providers')) return Response.json({providers:[{id:'default', name:'Default'}]});
    if (expired) return Response.json({error:{code:'SESSION_EXPIRED',message:'Expired'}},{status:401});
    if (url.endsWith('/access')) return Response.json({allowed:true,matchedGroup:`team-${++reads}`,lastSeenAt:null});
    return Response.json({user:{displayName:'Tester',role:'USER'},csrfToken:'test'});
  });
  root = createRoot(host);
  await act(async () => root.render(<App/>));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();vi.restoreAllMocks();
});
it('links the project repository from the footer', () => {
  const link = host.querySelector<HTMLAnchorElement>('footer a[href="https://github.com/mrB4el/The-One-VPN-portal"]');
  expect(link?.textContent).toBe('GitHub');
  expect(link?.rel).toBe('noreferrer');
});

it('refresh reloads access on the same route', async () => {
  expect(host.textContent).toContain('team-1');
  await click('Обновить');
  expect(host.textContent).toContain('team-2');
});
it('shows a failed logout rather than pretending the session ended', async () => {
  await click('Выйти');
  expect(host.textContent).toContain('Выход не подтверждён');
  expect(host.textContent).not.toContain('Rejected');
  expect(host.textContent).not.toContain('Войти');
});
it('clears private views on expiry after boot', async () => {
  expired = true;
  await click('Обновить');
  expect(host.textContent).toContain('Войти');
  expect(host.textContent).not.toContain('Tester');
});

import { AdminPage } from '../src/pages/Admin';
it('monitors by capability, not provider name, and drops obsolete readings on failure', async () => {
  let samples = 0;
  vi.stubGlobal('fetch', async (url:string, init:RequestInit) => {
    if (url.endsWith('/panels')) return Response.json({panels:[{id:7,name:'Lab',kind:'reference',enabled:true,capabilities:{monitoring:true},assignments:1,queued:0},{id:8,name:'Unsupported',kind:'3xui',enabled:true,assignments:0,queued:0}]});
    if (url.endsWith('/admin/panels/monitor') && init.body === JSON.stringify({id:7})) {
      if (++samples > 1) return new Response(null,{status:502});
      return Response.json({checkedAt:'2026-12-23T12:00:00Z',enabled:true,online:2,up:1024,down:null,lastSyncedAt:null});
    }
    return Response.json({jobs:[],events:[],total:1});
  });
  await act(async()=>root.render(<AdminPage manage onSignOut={async()=>{}}/>));
  expect(samples).toBe(0);
  expect([...host.querySelectorAll('li')].find(row => row.textContent?.includes('Lab'))?.textContent).toContain('Мониторинг');
  expect([...host.querySelectorAll('li')].find(row => row.textContent?.includes('Unsupported'))?.textContent).not.toContain('Мониторинг');
  await click('Мониторинг');
  expect(host.textContent).toContain('1 KiB');
  expect(host.textContent).toContain('Онлайн по данным панели: 2');
  await click('Обновить');
  expect(samples).toBe(2);
  expect(host.textContent).not.toContain('1 KiB');
  expect(host.querySelector('.overview [role=alert]')).toBeTruthy();
});

it('queue console opens overdue work and clears confirmations on navigation', async()=>{
  const urls:URL[]=[];
  vi.stubGlobal('fetch',async(url:string,init?:RequestInit)=>{
    const u=new URL(url,location.origin);
    if(init?.method==='POST') throw Error('unexpected write');
    if(u.pathname.endsWith('/summary')) return Response.json({total:18,blocked:1,pending:4,failed:2,issues:5,overdue:3,running:2});
    if(u.pathname.endsWith('/jobs')) urls.push(u);
    return Response.json({panels:[],events:[],jobs:[{id:90,userId:2,backendId:7,status:'FAILED',attempts:5,
      maxAttempts:5,action:'suspend',retryCandidate:true}],nextBefore:u.searchParams.has('before')?null:90});
  });
  await act(async()=>root.render(<AdminPage manage onSignOut={async()=>{}}/>));
  const overdue=host.querySelector<HTMLButtonElement>('[data-queue="overdue"]');
  expect(overdue?.textContent).toContain('3');
  await act(async()=>overdue!.click());
  const query=()=>urls.at(-1)!.searchParams;
  expect(query().get('view')).toBe('overdue');
  await click('Повторить задачу');
  expect(host.querySelector('[role=alertdialog]')).toBeTruthy();
  await click('Далее');
  expect(host.querySelector('[role=alertdialog]')).toBeNull();
  expect(query().get('before')).toBe('90');
  await click('Назад');
  expect(query().has('before')).toBe(false);
  await click('Повторить неудачные');
  await act(async()=>setInput(host.querySelector<HTMLInputElement>('input[name=backendId]')!,'7'));
  expect(host.querySelector('[role=alertdialog]')).toBeNull();
  expect(query().get('backendId')).toBe('7');
  await act(async()=>setInput(host.querySelector<HTMLInputElement>('input[name=userId]')!,'2'));
  expect(query().get('userId')).toBe('2');
  expect(query().get('view')).toBe('overdue');
  await click('Сбросить фильтры');
  expect(query().toString()).toBe('limit=50');
});

it('queue console names the jobs a bulk retry did not queue', async()=>{
  const jobs=[1,2,3].map(id=>({id,userId:2,backendId:3,status:'FAILED',action:'suspend',attempts:5,maxAttempts:5,retryCandidate:true}));
  vi.stubGlobal('fetch',async(_url:string,init?:RequestInit)=>Response.json(init?.method==='POST'
    ? {queued:1,skipped:1,failed:1,skippedIds:[2],failedIds:[3]} : {jobs,panels:[],events:[]}));
  await act(async()=>root.render(<AdminPage manage onSignOut={async()=>{}}/>));
  await click('Задачи');
  await click('Повторить неудачные');
  await click('Подтвердить');
  expect(host.textContent).toContain('Пропущено: 1 (#2)');
  expect(host.textContent).toContain('Сбой при постановке: 1 (#3)');
});

it('queue console opens a panel issue list without leaking filters between tabs',async()=>{
  const urls:URL[]=[];
  vi.stubGlobal('fetch',async(url:string)=>{
    const u=new URL(url,location.origin);
    if(u.pathname.endsWith('/jobs')) urls.push(u);
    return Response.json({panels:[{id:7,name:'Oslo',enabled:true,assignments:1,issues:4,queued:0}],events:[],jobs:[]});
  });
  await act(async()=>root.render(<AdminPage manage onSignOut={async()=>{}}/>));
  const open=host.querySelector<HTMLButtonElement>('[data-panel-issues="7"]');
  expect(open?.textContent).toContain('4');
  await act(async()=>open!.click());
  expect(urls.at(-1)?.searchParams.get('backendId')).toBe('7');
  expect(urls.at(-1)?.searchParams.get('view')).toBe('issues');
  await click('Задачи');
  expect(urls.at(-1)?.search).toBe('?limit=50');
});

it('opens admin overview, isolates audit failures and links to jobs', async () => {
  let broken = false;
  const createdAt = '2026-12-23T12:00:00Z';
  vi.stubGlobal('fetch', async (url:string) => {
    if (url.endsWith('/summary')) return Response.json({total:18,blocked:1,pending:4,failed:2});
    if (url.endsWith('/panels')) return Response.json({panels:[
      {id:1,name:'Berlin',enabled:true,assignments:7,queued:3,issues:0},
      {id:2,name:'Oslo',enabled:false,assignments:5,queued:1,issues:2}]});
    if (url.endsWith('/audit?limit=5')) return broken ? new Response(null,{status:503}) :
      Response.json({events:[{id:1,action:'panel.rename',success:false,createdAt,metadata:{detail:'private'}}]});
    if (url.endsWith('/jobs?limit=3')) return Response.json({jobs:[{id:11,action:'sync',status:'RUNNING',createdAt}]});
    return Response.json({jobs:[]});
  });
  await act(async()=>root.render(<AdminPage manage onSignOut={async()=>{}}/>));
  const current = () => host.querySelector('.rail [aria-current=page]')?.textContent;
  expect(current()).toBe('Обзор');
  const overview = () => host.querySelector('.overview')!;
  for (const text of ['Berlin','Oslo','Назначений: 12','Отключена','panel.rename','В работе'])
    expect(overview().textContent).toContain(text);
  expect(overview().textContent).not.toContain('private');
  broken = true;
  await click('Обновить');
  expect(overview().querySelector('[role=alert]')).toBeTruthy();
  expect(overview().textContent).not.toContain('panel.rename');
  expect(overview().textContent).toContain('Berlin');
  await click('Все задачи');
  expect(current()).toBe('Задачи');
});

it('shows audit names and emails instead of IDs only', async () => {
  vi.stubGlobal('fetch', async (url:string) => {
    if (url.endsWith('/audit?limit=50')) return Response.json({events:[{
      id: 1,
      actorType: 'admin',
      actorId: '4',
      actor: {displayName:'Local Administrator',email:null,role:'ADMIN'},
      action: 'admin.user.block',
      targetType: 'user',
      targetId: '9',
      target: {displayName:'Olga Employee',email:'olga@example.test',role:'USER'},
      backendId: null,
      success: true,
      metadata: {},
      createdAt: '2026-12-23T12:00:00Z',
    }]});
    return Response.json({total:0,blocked:0,pending:0,failed:0});
  });
  await act(async()=>root.render(<AdminPage manage onSignOut={async()=>{}}/>));
  await click('Аудит');
  expect(host.textContent).toContain('Local Administrator');
  expect(host.textContent).toContain('ADMIN · #4');
  expect(host.textContent).toContain('Olga Employee');
  expect(host.textContent).toContain('olga@example.test · #9');
  const input = host.querySelector<HTMLInputElement>('input[type="search"]')!;
  await act(async () => {
    input.value = "olga@example.test";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(host.textContent).toContain("Olga Employee");
});

async function openAdmin(total = 1) {
  const row = {id: 42, displayName:'Test Admin', email:null, status:'ACTIVE', groups:[], devices:[], recentJobs:[], backendUsers:[]};
  const fetcher = vi.fn(async (url: string, _init?: RequestInit) => {
    if(url.endsWith('/summary'))return Response.json({total:301,blocked:2,pending:7,failed:3});
    if (url.includes('/jobs')) return Response.json({jobs:[]});
    if (url.endsWith('/resync')) throw new Error('network');
    if (url.endsWith('/42')) return Response.json(row);
    return Response.json({users:[row],total});
  });
  vi.stubGlobal('fetch', fetcher);
  await act(async () => root.render(<AdminPage onSignOut={async () => {}}/>));
  return fetcher;
}
it('bulk resync confirms only selected rows and retries only uncertain requests with the original key', async () => {
  const users = [101,102,103].map(id=>({id,displayName:`User ${id}`,status:'ACTIVE',groups:[]}));
  const sends: Array<[number,string|null]> = [];
  vi.stubGlobal('fetch', async (url:string, init?:RequestInit) => {
    if (!url.endsWith('/resync')) return Response.json({users,total:3});
    const id = Number(url.split('/').at(-2));
    sends.push([id,new Headers(init?.headers).get('Idempotency-Key')]);
    if (id===102 && sends.length===2) throw new TypeError('network');
    return Response.json({userId:id,jobsEnqueued:id===101?2:0,replayed:id===102});
  });
  await act(async()=>root.render(<AdminPage onSignOut={async()=>{}}/>));
  const boxes = host.querySelectorAll<HTMLInputElement>('tbody input[type=checkbox]');
  expect(boxes).toHaveLength(3);
  for(const i of [0,1]) await act(async()=>boxes[i]!.click());
  await click('Синхронизировать выбранных');
  const review = host.querySelector('[role=alertdialog]')!.textContent;
  expect(review).toContain('User 101');
  expect(review).toContain('User 102');
  expect(review).not.toContain('User 103');
  expect(sends).toHaveLength(0);
  await click('Подтвердить');
  expect(host.textContent).toContain('Добавлено задач: 2');
  await click('Повторить неподтверждённые');
  expect(sends.map(([id])=>id)).toEqual([101,102,102]);
  expect(sends[1]![1]).toBeTruthy();
  expect(sends[1]![1]).toBe(sends[2]![1]);
  expect(host.textContent).toContain('Запрос уже принят');
  expect(host.textContent).not.toContain('Повторить неподтверждённые');
});
it('bulk selection expires on page change without sending a command', async () => {
  const fetcher = await openAdmin(21);
  await act(async()=>host.querySelector<HTMLInputElement>('tbody input[type=checkbox]')!.click());
  await click('Синхронизировать выбранных');
  await click('Далее');
  expect(host.querySelector('[role=alertdialog]')).toBeNull();
  expect(host.querySelector<HTMLInputElement>('tbody input[type=checkbox]')!.checked).toBe(false);
  expect(fetcher.mock.calls.some(([,init])=>init?.method==='POST')).toBe(false);
});

it('bulk stops on forbidden, hides private errors and marks unsent rows', async () => {
  const users = [201,202].map(id=>({id,displayName:`User ${id}`,status:'ACTIVE',groups:[]}));
  const writes:string[] = [];
  vi.stubGlobal('fetch', async (url:string) => {
    if (!url.endsWith('/resync')) return Response.json({users,total:2});
    writes.push(new URL(url, location.origin).pathname);
    return Response.json({error:{code:'FORBIDDEN',message:'private SQL',retryable:true,requestId:'ref-201'}},{status:403});
  });
  await act(async()=>root.render(<AdminPage onSignOut={async()=>{}}/>));
  for(const box of host.querySelectorAll<HTMLInputElement>('tbody input[type=checkbox]')) await act(async()=>box.click());
  await click('Синхронизировать выбранных');
  await click('Подтвердить');
  expect(writes).toEqual(['/api/admin/users/201/resync']);
  expect(host.textContent).toContain('Не отправлено');
  expect(host.textContent).not.toContain('private SQL');
  expect(host.textContent).not.toContain('Повторить неподтверждённые');
});

it('bulk retains the key if a success response omits the job count', async () => {
  const fetcher = await openAdmin();
  await act(async()=>host.querySelector<HTMLInputElement>('tbody input[type=checkbox]')!.click());
  await click('Синхронизировать выбранных');
  fetcher.mockResolvedValueOnce(Response.json({userId:42}));
  await click('Подтвердить');
  expect(host.textContent).toContain('Повторить неподтверждённые');
  fetcher.mockResolvedValueOnce(Response.json({userId:42,jobsEnqueued:0}));
  await click('Повторить неподтверждённые');
  expect(host.textContent).toContain('Нет активных назначений');
  const keys = fetcher.mock.calls.filter(([url])=>url.endsWith('/resync')).map(([,init])=>new Headers(init?.headers).get('Idempotency-Key'));
  expect(keys).toEqual([expect.any(String),keys[0]]);
});

it.each([undefined, 3])('explicit assignment requires ADMIN review and sends the selected revision: %s', async (restoreVersion) => {
  const row = {id: 71, role:'USER',displayName:'Employee',status:'ACTIVE',groups:['vpn-users'],devices:[],recentJobs:[],backendUsers:[]};
  const panel = {backendId:8,name:'Office',group:'vpn-users',revision:crypto.randomUUID(),restoreVersion};
  const writes:unknown[] = [];
  vi.stubGlobal('fetch', async (url:string, init?:RequestInit) => {
    if (url.endsWith('/panels/assignments/71')) {
      if(init?.method !== 'POST') return Response.json({panels:[panel]});
      writes.push(JSON.parse(String(init.body)));
      return Response.json({userId:71,backendId:8,jobsEnqueued:0});
    }
    if(url.endsWith('/71')) return Response.json(row);
    return Response.json({users:[row],total:1});
  });
  const render = async (manage:boolean) => {
    await act(async()=>root.render(<AdminPage key={String(manage)} manage={manage} onSignOut={async()=>{}}/>));
    if (manage) await click('Пользователи');
    await click('Детали');
  };
  await render(false);
  expect(host.textContent).not.toContain('Назначить панель');
  await render(true);
  expect(host.textContent).toContain('Назначить панель');
  await click('Назначить панель');
  await click('Office · vpn-users');
  const review = host.querySelector('[role=alertdialog]')!.textContent;
  expect(review).toContain('Employee');
  expect(review).toContain('Office');
  expect(review).toContain('Strict');
  if (restoreVersion) expect(review).toContain('Старые ключи не восстановятся');
  expect(writes).toEqual([]);
  await click('Подтвердить');
  expect(writes).toEqual([{backendId:8,revision:panel.revision,...(restoreVersion && {restoreVersion})}]);
  expect(host.textContent).toContain('Заявка на назначение создана');
});

it('bulk holds require uniform employee state, review and fresh versions', async () => {
  const updatedAt = '2026-01-01T00:00:00.000Z';
  const users = [301,302,303].map(id=>({id,displayName:`Staff ${id}`,role:id===303?'ADMIN':'USER',status:'ACTIVE',adminBlocked:false,updatedAt,groups:[]}));
  const writes:string[] = [];
  vi.stubGlobal('fetch',async(url:string,init?:RequestInit)=>{
    if(init?.method!=='POST') return Response.json({users,total:3});
    const [,id,action] = url.match(/users\/(\d+)\/(block|unblock)$/)!;
    writes.push(`${action}:${id}:${JSON.parse(String(init.body)).expectedUpdatedAt}`);
    users.find(u=>u.id===Number(id))!.adminBlocked=action==='block';
    return Response.json({userId:Number(id),status:action==='block'?'BLOCKED':'DISABLED',jobsEnqueued:0});
  });
  await act(async()=>root.render(<AdminPage onSignOut={async()=>{}}/>));
  const pick = async(i:number)=>act(async()=>host.querySelectorAll<HTMLInputElement>('tbody input[type=checkbox]')[i]!.click());
  await pick(0); await pick(1); await pick(2);
  expect(host.textContent).not.toContain('Заблокировать выбранных');
  await pick(2);
  expect(host.textContent).toContain('Заблокировать выбранных');
  await click('Заблокировать выбранных');
  expect(writes).toEqual([]);
  expect(host.querySelector('[role=alertdialog]')?.textContent).toContain('Staff 302');
  await click('Подтвердить');
  expect(writes).toEqual([`block:301:${updatedAt}`,`block:302:${updatedAt}`]);
  await click('Закрыть результаты');
  await pick(0); await pick(1);
  await click('Снять блок с выбранных');
  expect(host.querySelector('[role=alertdialog]')?.textContent).toContain('новый вход');
  await click('Подтвердить');
  expect(writes.slice(2)).toEqual([`unblock:301:${updatedAt}`,`unblock:302:${updatedAt}`]);
});

it('bulk retry confirms only eligible visible jobs and panel IDs',async()=>{
  const writes:unknown[]=[];
  const jobs=[1,2,3].map(id=>({id,backendId:id,userId:2,action:id===1?'suspend':'resync',status:'FAILED',retryCandidate:id!==3,attempts:5,maxAttempts:5,lastError:'PANEL_OFFLINE'}));
  vi.stubGlobal('fetch',async(url:string,init?:RequestInit)=>{
    if(init?.method==='POST'){writes.push(JSON.parse(String(init.body)));return Response.json({queued:1,skipped:1});}
    return Response.json({jobs,users:[],total:0});
  });
  await act(async()=>root.render(<AdminPage manage onSignOut={async()=>{}}/>));
  await click('Задачи');
  expect(host.textContent).toContain('Повторить неудачные');
  await click('Повторить неудачные');
  expect(host.querySelector('[role=alertdialog]')?.textContent).toContain('#1, #2');
  expect(writes).toEqual([]);
  await click('Подтвердить');
  expect(writes).toEqual([{jobs:[{id:1,attempts:5},{id:2,attempts:5}]}]);
  expect(host.textContent).toContain('Пропущено: 1');
});
it('bulk retry can be cancelled and reports localized errors without automatic retry',async()=>{
  const writes:unknown[]=[];
  let fail=false;
  const jobs=[1,2].map(id=>({id,backendId:id,userId:2,action:id===1?'suspend':'resync',status:'FAILED',retryCandidate:true,attempts:5,maxAttempts:5,lastError:'PANEL_OFFLINE'}));
  vi.stubGlobal('fetch',async(url:string,init?:RequestInit)=>{
    if(init?.method==='POST'){
      writes.push(JSON.parse(String(init.body)));
      return fail?Response.json({error:{code:'CONFLICT',message:'private SQL'}},{status:409}):Response.json({queued:1,skipped:1});
    }
    return Response.json({jobs,users:[],total:0});
  });
  await act(async()=>root.render(<AdminPage manage onSignOut={async()=>{}}/>));
  await click('Задачи');
  await click('Повторить неудачные');
  expect(host.querySelector('[role=alertdialog]')?.textContent).toContain('#1, #2');
  await click('Отмена');
  expect(host.querySelector('[role=alertdialog]')).toBeNull();
  expect(writes).toEqual([]);
  fail=true;
  await click('Повторить неудачные');
  await click('Подтвердить');
  expect(writes).toHaveLength(1);
  expect(host.querySelector('[role=alert]')?.textContent).toContain(strings('ru').t('CONFLICT'));
  expect(host.textContent).not.toContain('private SQL');
  expect(writes).toHaveLength(1);
});

it('bulk retry locks its actions while sending and refreshes the list once',async()=>{
  const jobs=[{id:1,backendId:4,userId:2,action:'suspend',status:'FAILED',retryCandidate:true,attempts:5,maxAttempts:5,lastError:'REVOKE_PENDING'}];
  let resolvePost!:(r:Response)=>void;
  const post=new Promise<Response>(resolve=>{resolvePost=resolve});
  let lists=0;
  vi.stubGlobal('fetch',async(url:string,init?:RequestInit)=>{
    if(init?.method==='POST') return post;
    if(url.includes('/jobs')&&!url.includes('limit=3')) lists++;
    return Response.json({jobs:lists===1?jobs:[],users:[],total:0});
  });
  await act(async()=>root.render(<AdminPage manage onSignOut={async()=>{}}/>));
  await click('Задачи');
  await click('Повторить неудачные');
  const button=(label:string)=>[...host.querySelectorAll('button')].find(b=>b.textContent===label) as HTMLButtonElement;
  await click('Подтвердить');
  expect(button('Подтвердить').disabled).toBe(true);
  expect(button('Отмена').disabled).toBe(true);
  expect(button('Повторить неудачные').disabled).toBe(true);
  const before=lists;
  await act(async()=>{resolvePost(Response.json({queued:1,skipped:0})); await post;});
  await act(async()=>{await Promise.resolve();});
  expect(lists).toBe(before+1);
  expect(host.textContent).toContain(strings('ru').t('adm_retryFailedResult',{queued:1,skipped:0}));
});

it('explains unsupported issuance without offering to replay it', async()=>{
  const job = {id:5, userId:2, backendId:1, action:'provision', status:'UNSUPPORTED', attempts:1,
    maxAttempts:5, lastError:'BACKEND_UNSUPPORTED', retryCandidate:false};
  vi.stubGlobal('fetch',async()=>Response.json({jobs:[job],users:[],total:0}));
  await act(async()=>root.render(<AdminPage manage onSignOut={async()=>{}}/>));
  await click('Задачи');
  expect(host.textContent).toContain('Проверьте совместимость панели');
  expect(host.textContent).toContain('Выдачу нельзя повторить из очереди');
  expect(host.textContent).not.toContain('BACKEND_UNSUPPORTED');
  expect([...host.querySelectorAll('button')].some(b=>b.textContent==='Повторить задачу')).toBe(false);
});

it('binds an unsupported removal retry to the reviewed attempt', async()=>{
  const job = {id:6,userId:2,backendId:1,action:'suspend',status:'UNSUPPORTED',attempts:1,
    maxAttempts:5,lastError:'BACKEND_UNSUPPORTED',retryCandidate:true,recoveryCheckAt:'2026-12-31T12:05:00Z'};
  const writes:unknown[]=[];
  vi.stubGlobal('fetch',async(url:string,init?:RequestInit)=>{
    if(init?.method==='POST') {writes.push([url,init.body]);return Response.json({sourceId:6,jobId:6});}
    return Response.json({jobs:[job],users:[],total:0});
  });
  await act(async()=>root.render(<AdminPage manage onSignOut={async()=>{}}/>));
  await click('Задачи');
  expect(host.textContent).toContain('Проверка панели не раньше');
  await click('Повторить задачу');
  expect(writes).toEqual([]);
  await click('Подтвердить');
  expect(writes).toEqual([[expect.stringContaining('/api/admin/jobs/6/retry'),JSON.stringify({attempts:1})]]);
});

it('shows localized safe job errors in Jobs and retries failed suspend jobs',async()=>{
  const codes=['PANEL_OFFLINE','REVOKE_PENDING','PANEL_REMOVED_UNVERIFIED','FAILED','PANEL_AUTH_REQUIRED'];
  const writes:string[]=[];
  const jobs=codes.map((lastError,i)=>({id:200+i,status:'FAILED',userId:2,backendId:3,action:'suspend',attempts:5,maxAttempts:5,retryCandidate:i===0,availableAt:'2026-01-01T10:00:00Z',lastError}));
  vi.stubGlobal('fetch',async(url:string,init?:RequestInit)=>{
    if(init?.method==='POST'){writes.push(new URL(url,location.origin).pathname);return Response.json({sourceId:200,jobId:999});}
    return Response.json({jobs:writes.length?[]:jobs,users:[],total:0});
  });
  await act(async()=>root.render(<AdminPage manage onSignOut={async()=>{}}/>));
  await click('Задачи');
  expect(host.textContent).toContain('Проверьте токен и права доступа к панели');
  for(const key of ['err_PANEL_OFFLINE','err_REVOKE_PENDING','err_PANEL_REMOVED_UNVERIFIED','err_FAILED'])
    expect(host.textContent).toContain(strings('ru').t(key));
  for(const code of codes) expect(host.textContent).not.toContain(code);
  await click('Повторить задачу');
  const dialog=host.querySelector('[role=alertdialog]')?.textContent;
  expect(dialog).toContain('#200');
  expect(dialog).toContain(strings('ru').t('c_retrySuspendScope'));
  expect(writes).toEqual([]);
  await click('Подтвердить');
  expect(writes).toEqual(['/api/admin/jobs/200/retry']);
  expect(host.textContent).toContain('#999');
});

it('job retry shows schedule, confirms only eligible failures and refreshes once', async()=>{
  const writes:string[]=[];
  const jobs = ['FAILED','UNSUPPORTED','PENDING'].map((status,i)=>({id:91+i,status,userId:2,backendId:3,action:'resync',attempts:i===2?1:5,maxAttempts:5,retryCandidate:i===0,availableAt:'2026-01-01T10:00:00Z',lastError:'private SQL'}));
  vi.stubGlobal('fetch',async(url:string,init?:RequestInit)=>{
    if(init?.method==='POST') {writes.push(new URL(url,location.origin).pathname);return Response.json({sourceId:91,jobId:94});}
    return Response.json({jobs:writes.length?[]:jobs,users:[],total:0});
  });
  await act(async()=>root.render(<AdminPage manage onSignOut={async()=>{}}/>));
  await click('Задачи');
  expect(host.textContent).toContain('1 / 5');
  expect(host.textContent).not.toContain('private SQL');
  expect([...host.querySelectorAll('button')].filter(b=>b.textContent==='Повторить задачу')).toHaveLength(1);
  await click('Повторить задачу');
  expect(host.querySelector('[role=alertdialog]')?.textContent).toContain('#91');
  expect(writes).toEqual([]);
  await click('Подтвердить');
  expect(writes).toEqual(['/api/admin/jobs/91/retry']);
  expect(host.textContent).toContain('#94');
  expect(host.textContent).not.toContain('Повторить задачу');
});

it('C3 requires a loaded revision for writes and rejects renamed SVG before preview',async()=>{
  await openAdmin();
  await act(async()=>root.render(<AdminPage manage onSignOut={async()=>{}}/>));
  await click('Оформление портала');
  const form=host.querySelector('form')!;
  await act(async()=>form.requestSubmit());
  expect(host.querySelector('output')).toBeTruthy();
  expect([...host.querySelectorAll('button')].find(b=>b.textContent==='Опубликовать')?.disabled).toBe(true);
  const input=host.querySelector<HTMLInputElement>('input[name=logoRgba]')!;
  Object.defineProperty(input,'files',{value:[new File(['<svg/>'],'unsafe.png',{type:'image/png'})]});
  await act(async()=>input.dispatchEvent(new Event('change',{bubbles:true})));
  expect(host.querySelector('output')).toBeNull();
  expect(host.querySelector('[role=alert]')?.textContent).toContain('PNG');
});

it('C3 security requires admin confirmation before changing session lifetime', async()=>{
  const writes:unknown[]=[];
  vi.stubGlobal('fetch',async(url:string,init?:RequestInit)=>{
    if(url.endsWith('/admin/security') && init?.method==='POST'){
      writes.push(JSON.parse(String(init.body)));
      return Response.json({error:{code:'CONFLICT'}},{status:409});
    }
    return Response.json({revision:2,serverSeconds:3600,limitSeconds:null,effectiveSeconds:3600,users:[],total:0});
  });
  const render = async(manage:boolean)=>act(async()=>root.render(<AdminPage manage={manage} onSignOut={async()=>{}}/>));
  await render(false);
  expect(host.querySelector('nav')?.textContent).not.toContain('Безопасность');
  await render(true);
  await click('Безопасность');
  const field = host.querySelector<HTMLInputElement>('input[name=limitSeconds]')!;
  expect(field.max).toBe('3600');
  field.value='900';
  // Native submit activation requires a connected form in jsdom.
  document.body.append(host);
  try { await click('Проверить изменения'); } finally { host.remove(); }
  expect(writes).toEqual([]);
  expect(host.querySelector('[role=alertdialog]')?.textContent).toContain('900');
  await click('Подтвердить');
  expect(writes).toEqual([{revision:2,limitSeconds:900}]);
  expect(host.querySelector('[role=alert]')?.textContent).toContain('Версия изменилась');
});

it('C3 IdP hides controls from operators and confirms an exact provider revision', async()=>{
  const writes:unknown[]=[];
  const providers = ['default','office'].map((id,i)=>({id,label:id,revision:`rev${i}`,canPause:i===1,paused:false,
    issuer:`https://${id}.invalid`,callback:`https://vpn.invalid/auth/callback/${id}`,groupCount:2}));
  vi.stubGlobal('fetch',async(url:string,init?:RequestInit)=>{
    if(url.endsWith('/admin/idp') && init?.method==='POST'){
      writes.push(JSON.parse(String(init.body)));
      return Response.json({error:{code:'CONFLICT',message:'private'}},{status:409});
    }
    return Response.json({providers,users:[],total:0});
  });
  const render = async(manage:boolean)=>act(async()=>root.render(<AdminPage manage={manage} onSignOut={async()=>{}}/>));
  await render(false);
  expect(host.textContent).not.toContain('Провайдеры входа');
  await render(true);
  expect(host.textContent).toContain('Провайдеры входа');
  await click('Провайдеры входа');
  const toggles=host.querySelectorAll<HTMLInputElement>('input[name=paused]');
  expect(toggles).toHaveLength(2);
  expect(toggles[0]!.disabled).toBe(true);
  await act(async()=>toggles[1]!.click());
  const form=host.querySelectorAll('form')[1]!;
  (form.elements.namedItem('label') as HTMLInputElement).value='Staff';
  await act(async()=>form.requestSubmit());
  expect(writes).toEqual([]);
  expect(host.querySelector('[role=alertdialog]')?.textContent).toContain('office');
  await click('Подтвердить');
  expect(writes).toEqual([{id:'office',label:'Staff',revision:'rev1',paused:true}]);
  expect(host.querySelector('[role=alert]')?.textContent).toContain('Версия изменилась');
});

it('includes all terminal job states', async () => {
  await openAdmin();
  await click('Задачи');
  expect([...host.querySelectorAll('option')].map(o=>o.value)).toEqual(expect.arrayContaining(['SUPERSEDED','UNSUPPORTED']));
});
it('reuses the resync key after an uncertain network result', async () => {
  const fetcher = await openAdmin();
  await click('Детали');
  await click('Синхронизировать');
  expect(fetcher.mock.calls.some(([url])=>url.endsWith('/resync'))).toBe(false);
  expect(host.querySelector('[role="alertdialog"]')?.textContent).toContain('Test Admin');
  await click('Подтвердить');
  await click('Подтвердить');
  const keys = fetcher.mock.calls.filter(([url])=>url.endsWith('/resync')).map(([,init])=>new Headers(init?.headers).get('Idempotency-Key'));
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBe(keys[0]);
});
it('shows global admin counts independently of the filtered total', async () => {
  await openAdmin();
  expect([...host.querySelectorAll('dl.metrics dd')].map(e=>e.textContent)).toEqual(['301','2','7','3']);
});

it('pages on the server and resets the offset on a new search', async () => {
  const fetcher=await openAdmin(221);
  const params=()=>Object.fromEntries(new URL(fetcher.mock.calls.filter(([url])=>url.includes('/users?')).at(-1)![0],location.origin).searchParams);
  expect(params()).toMatchObject({limit:'20',offset:'0'});
  await click('Далее');
  expect(params().offset).toBe('20');
  const form=host.querySelector('form')!;
  for(const [name,value] of Object.entries({q:'  a+b & c ',status:'ACTIVE',sort:'displayName',dir:'asc'})){
    const control=form.elements.namedItem(name) as HTMLInputElement;
    control.value=value;
  }
  await act(async()=>form.requestSubmit());
  expect(params()).toMatchObject({q:'a+b & c',status:'ACTIVE',sort:'displayName',dir:'asc',offset:'0'});
});

import { Shell, strings } from '../src/ui';
import { defaultBrand } from '../src/branding';
it('localizes admin navigation and protects audit error details', async()=>{
  vi.spyOn(navigator,'language','get').mockReturnValue('en');
  vi.stubGlobal('fetch',async(url:string)=>url.includes('/panels')?
    Response.json({panels:[{id:1,name:'Lab',kind:'3xui',enabled:true,assignments:2,queued:1,issues:0}]}):url.includes('/audit')?
    Response.json({error:{code:'NOT_FOUND',message:'private SQL',requestId:'ref-18'}},{status:404}):
    Response.json({users:[],total:0,pending:0,failed:0,blocked:0}));
  await act(async()=>root.render(<Shell area="admin" brand={defaultBrand} signOut={async()=>{}}><AdminPage onSignOut={async()=>{}}/></Shell>));
  expect(host.textContent).toContain('Users');
  await click('VPN panels');
  expect(host.textContent).toContain('does not terminate');
  await click('Audit');
  expect(host.querySelector('[role=alert]')?.textContent).toContain('ref-18');
  expect(host.textContent).not.toContain('private SQL');
});

it('requires a new confirmation after refreshing the user detail', async () => {
  const fetcher = await openAdmin();
  await click('Детали');
  await click('Заблокировать');
  expect(host.querySelector('[role="alertdialog"]')).not.toBeNull();
  await click('Обновить');
  expect(fetcher.mock.calls.filter(([url]) => url.endsWith('/42'))).toHaveLength(2);
  expect(host.querySelector('[role="alertdialog"]')).toBeNull();
  expect(host.textContent).toContain('Заблокировать');
  expect(fetcher.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
});

it("backs up when a refreshed search no longer has a last page", async () => {
  const fetcher = await openAdmin(21);
  await click("Далее");
  const original = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (url, init) => {
    if (
      url.includes("/users?") &&
      new URL(url, location.origin).searchParams.get("offset") === "20"
    ) {
      return Response.json({ users: [], total: 20 });
    }
    return original(url, init);
  });
  await click("Обновить");
  const requests = fetcher.mock.calls.filter(([url]) =>
    url.includes("/users?"),
  );
  expect(
    new URL(requests.at(-1)![0], location.origin).searchParams.get("offset"),
  ).toBe("0");
  expect(host.textContent).toContain("Test Admin");
});

it("submits a write-only token only for the selected approved profile", async () => {
  vi.spyOn(navigator, "language", "get").mockReturnValue("en");
  document.body.append(host);
  const writes: unknown[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (init.method === "POST") writes.push([url.split("/").pop(), JSON.parse(String(init.body))]);
    return Response.json({panels: [], profiles: [], groups: [], users: [], total: 0,
      activationPending:true, revision:"saved", targets: [{id:"broken",revision:"bad",unavailable:true},{id:"lab",revision:null},{id:"other",revision:"rev"}]});
  });
  await act(async () => root.render(<Shell area="admin" brand={defaultBrand} signOut={async () => {}}>
    <AdminPage manage onSignOut={async () => {}} /></Shell>));
  await click("VPN panels");
  expect(host.textContent).toContain("Cannot read the stored token");
  expect([...host.querySelectorAll("button")].filter(b=>b.textContent === "Rotate token")).toHaveLength(1);
  await click("Rotate token");
  const field = host.querySelector<HTMLInputElement>('input[type="password"][name="token"]')!;
  field.value = "example-only";
  await click("Verify and save");
  expect(writes).toEqual([["token",{profile:"other",revision:"rev",token:"example-only"}]]);
  expect(field.value).toBe("");
  expect(host.textContent).toContain("Token saved");
});

it("diagnoses a panel before any OIDC group exists", async () => {
  vi.spyOn(navigator, "language", "get").mockReturnValue("en");
  vi.stubGlobal("fetch", async (url: string) => Response.json(url.endsWith("/probe")
    ? { version: "3.12.0", total: 2, inbounds: [{ id: 9, port: 443 }] }
    : { panels: [], profiles: ["office"], groups: [], users: [], total: 0 }));
  await act(async () => root.render(<Shell area="admin" brand={defaultBrand} signOut={async () => {}}>
    <AdminPage manage onSignOut={async () => {}} /></Shell>));
  await click("VPN panels");
  await click("New connection");
  expect(host.textContent).toContain("Check connection");
  await click("Check connection");
  expect(host.textContent).toContain("3.12.0");
  expect(host.textContent).toContain("VLESS #9");
  expect(host.textContent).toContain("Revocation mode could not be read");
  expect(host.textContent).not.toContain("Save and enable");
});

it("flags a panel that restarts Xray on removal", async () => {
  vi.spyOn(navigator, "language", "get").mockReturnValue("en");
  vi.stubGlobal("fetch", async (url: string) => Response.json(url.endsWith("/probe")
    ? { version: "3.12.0", total: 1, inbounds: [{ id: 9, port: 443 }], revocationIsolation: false }
    : { panels: [], profiles: ["office"], groups: [], users: [], total: 0 }));
  await act(async () => root.render(<Shell area="admin" brand={defaultBrand} signOut={async () => {}}>
    <AdminPage manage onSignOut={async () => {}} /></Shell>));
  await click("VPN panels");
  await click("New connection");
  await click("Check connection");
  expect(host.textContent).toContain("Revocation ends the session");
});

it("confirms isolated revocation when the panel never restarts on removal", async () => {
  vi.spyOn(navigator, "language", "get").mockReturnValue("en");
  vi.stubGlobal("fetch", async (url: string) => Response.json(url.endsWith("/probe")
    ? { version: "3.12.0", total: 1, inbounds: [{ id: 9, port: 443 }], revocationIsolation: true }
    : { panels: [], profiles: ["office"], groups: [], users: [], total: 0 }));
  await act(async () => root.render(<Shell area="admin" brand={defaultBrand} signOut={async () => {}}>
    <AdminPage manage onSignOut={async () => {}} /></Shell>));
  await click("VPN panels");
  await click("New connection");
  await click("Check connection");
  expect(host.textContent).toContain("Revocation is deny-only");
  expect(host.querySelector("[role=alert]")).toBeNull();
});

it.each([[true, "MCP is enabled"], [false, "MCP is disabled"], [undefined, "MCP status unavailable"]] as const)(
  "reports MCP setting %s without promising session termination", async (mcpEnabled, label) => {
  vi.spyOn(navigator, "language", "get").mockReturnValue("en");
  vi.stubGlobal("fetch", async (url: string) => Response.json(url.endsWith("/probe")
    ? { version: "3.13.0", mcpEnabled, total: 1, inbounds: [{ id: 9, port: 443 }], revocationIsolation: true }
    : { panels: [], profiles: ["office"], groups: [], users: [], total: 0 }));
  await act(async () => root.render(<Shell area="admin" brand={defaultBrand} signOut={async () => {}}>
    <AdminPage manage onSignOut={async () => {}} /></Shell>));
  await click("VPN panels");
  await click("New connection");
  await click("Check connection");
  expect(host.textContent).toContain(label);
  expect(host.textContent).not.toContain("deny-only");
  expect(host.textContent).toContain("No global restart");
});

it("edits LucX services without resending the panel token", async () => {
  vi.spyOn(navigator,"language","get").mockReturnValue("en");
  document.body.append(host);
  const writes:unknown[]=[];
  vi.stubGlobal("fetch",async(url:string,init:RequestInit)=>{
    if(url.endsWith("/xui/services")) {
      writes.push(JSON.parse(String(init.body)));
      return Response.json({revision:"new"});
    }
    return Response.json({panels:[],users:[],total:0,profiles:["office"],groups:[],
      targets:[{id:"office",revision:"old",editable:true}]});
  });
  await act(async()=>root.render(<Shell area="admin" brand={defaultBrand} signOut={async()=>{}}>
    <AdminPage manage onSignOut={async()=>{}} /></Shell>));
  await click("VPN panels");
  await click("LucX services");
  const automatic=host.querySelector<HTMLInputElement>('input[name="autoMember"]')!;
  expect(automatic?.type).toBe("checkbox");
  const key=host.querySelector<HTMLInputElement>('input[name="memberKey"]')!;
  const form=key.form!;
  const checkBase=host.querySelector<HTMLInputElement>('input[name="memberCheckBase"]')!;
  const checkKey=host.querySelector<HTMLInputElement>('input[name="memberCheckKey"]')!;
  expect(checkBase.type).toBe("url");
  expect(checkBase.maxLength).toBe(512);
  expect(checkBase.disabled).toBe(false);
  expect(checkKey.type).toBe("password");
  expect(checkKey.maxLength).toBe(256);
  expect(checkKey.getAttribute("autocomplete")).toBe("new-password");
  expect(checkKey.disabled).toBe(false);
  expect(host.textContent).toContain("CSQTT panel API");
  key.value="test-only";
  (form.elements.namedItem("memberBase") as HTMLInputElement).value="https://members.invalid/";
  await act(async()=>form.requestSubmit());
  expect(writes).toEqual([{profile:"office",revision:"old",memberBase:"https://members.invalid/",memberKey:"test-only"}]);
  expect(key.value).toBe("");
  await click("LucX services");
  const checkForm=host.querySelector<HTMLInputElement>('input[name="memberCheckBase"]')!.form!;
  (checkForm.elements.namedItem("memberCheckBase") as HTMLInputElement).value="https://check.invalid/";
  (checkForm.elements.namedItem("memberCheckKey") as HTMLInputElement).value="check-only";
  await act(async()=>checkForm.requestSubmit());
  expect(writes[1]).toEqual({profile:"office",revision:"old",memberCheckBase:"https://check.invalid/",memberCheckKey:"check-only"});
  await click("LucX services");
  const toggle=host.querySelector<HTMLInputElement>('input[name="autoMember"]')!;
  await act(async()=>{toggle.click();toggle.form!.requestSubmit();});
  expect(writes[2]).toEqual({profile:"office",revision:"old",autoMember:true});
});

it("disables CSQTT Native verification fields while services are saving", async () => {
  vi.spyOn(navigator,"language","get").mockReturnValue("en");
  document.body.append(host);
  let release!: () => void;
  const pending = new Promise<void>(r => { release = r; });
  const writes: unknown[] = [];
  vi.stubGlobal("fetch", async(url:string, init:RequestInit) => {
    if(url.endsWith("/xui/services")) {
      writes.push(JSON.parse(String(init.body)));
      await pending;
      return Response.json({revision:"new"});
    }
    return Response.json({panels:[],users:[],total:0,profiles:["office"],groups:[],
      targets:[{id:"office",revision:"old",editable:true}]});
  });
  await act(async()=>root.render(<Shell area="admin" brand={defaultBrand} signOut={async()=>{}}>
    <AdminPage manage onSignOut={async()=>{}} /></Shell>));
  await click("VPN panels");
  await click("LucX services");
  const checkBase=host.querySelector<HTMLInputElement>('input[name="memberCheckBase"]')!;
  const checkKey=host.querySelector<HTMLInputElement>('input[name="memberCheckKey"]')!;
  const form=checkBase.form!;
  checkBase.value="https://check.invalid/";
  checkKey.value="check-only";
  await act(async()=>{ form.requestSubmit(); });
  expect(checkBase.disabled).toBe(true);
  expect(checkKey.disabled).toBe(true);
  expect([...form.querySelectorAll("button")].every(b=>b.disabled)).toBe(true);
  await act(async()=>{ release(); await new Promise(r=>setTimeout(r,0)); });
  expect(writes).toEqual([{profile:"office",revision:"old",memberCheckBase:"https://check.invalid/",memberCheckKey:"check-only"}]);
  expect(host.querySelector('input[name="memberCheckBase"]')).toBeNull();
});

it("registers another panel through a write-only profile form, then opens its connection", async () => {
  vi.spyOn(navigator, "language", "get").mockReturnValue("en");
  document.body.append(host);
  const writes: unknown[] = [];
  const probes: unknown[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.endsWith("/xui/probe")) {
      probes.push(JSON.parse(String(init?.body)));
      return Response.json({version:"3.12.0",total:1,inbounds:[{id:7,port:443,protocol:"VLESS"}]});
    }
    if (url.endsWith("/xui/profiles")) {
      writes.push(JSON.parse(String(init.body)));
      return Response.json({id:"east",revision:"rev"});
    }
    return Response.json({panels:[],users:[],total:0,profiles:writes.length?["office","east"]:["office"],groups:[],canRegister:true});
  });
  await act(async () => root.render(<Shell area="admin" brand={defaultBrand} signOut={async () => {}}>
    <AdminPage manage onSignOut={async () => {}} /></Shell>));
  await click("VPN panels");
  expect(host.textContent).toContain("Add 3X-UI profile");
  await click("Add 3X-UI profile");
  expect(host.textContent).toContain("AmneziaWG 3.1");
  expect(host.textContent).toContain("CSQTT");
  expect(host.querySelector<HTMLInputElement>('input[name="memberKey"]')?.type).toBe("password");
  const data = {id:"east",base:"https://east.invalid/private/",subBase:"https://sub.invalid/links/",token:"fixture-token"};
  const form = host.querySelector<HTMLInputElement>('input[name="base"]')!.form!;
  for (const [name,value] of Object.entries(data)) (form.elements.namedItem(name) as HTMLInputElement).value=value;
  expect(form.querySelector<HTMLInputElement>('[name="token"]')!.type).toBe("password");
  await act(async () => form.requestSubmit());
  expect(writes).toEqual([data]);
  await click("New connection");
  expect(host.textContent).toContain("east");
  expect([...host.querySelectorAll("select")].find(s=>s.textContent?.includes("east"))?.value).toBe("east");
  expect(host.innerHTML).not.toContain(data.token);
  await act(async () => {});
  expect(probes).toEqual([{profile:"east"}]);
  expect(host.querySelector<HTMLSelectElement>(".panel-connection-form select")?.value).toBe("east");
});

it("registers a CSQTT-only LucX profile without a subscription base", async () => {
  vi.spyOn(navigator, "language", "get").mockReturnValue("en");
  document.body.append(host);
  const writes: unknown[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.endsWith("/xui/profiles")) {
      writes.push(JSON.parse(String(init.body)));
      return Response.json({id:"lucx",revision:"rev"});
    }
    return Response.json({panels:[],users:[],total:0,profiles:writes.length?["office","lucx"]:["office"],groups:[],canRegister:true});
  });
  await act(async () => root.render(<Shell area="admin" brand={defaultBrand} signOut={async () => {}}>
    <AdminPage manage onSignOut={async () => {}} /></Shell>));
  await click("VPN panels");
  await click("Add 3X-UI profile");
  const form = host.querySelector<HTMLInputElement>('input[name="base"]')!.form!;
  expect((form.elements.namedItem("subBase") as HTMLInputElement).required).toBe(false);
  const data = {id:"lucx",base:"https://lucx.mcc-soft.de/",token:"fixture-token"};
  for (const [name,value] of Object.entries(data)) (form.elements.namedItem(name) as HTMLInputElement).value=value;
  await act(async () => form.requestSubmit());
  expect(writes).toEqual([data]);
});

it("confirms profile removal locally in Russian, cancels without writing, and hides removal for static or in-use profiles", async () => {
  vi.spyOn(navigator, "language", "get").mockReturnValue("ru");
  const writes: unknown[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.endsWith("/admin/panels")) return Response.json({panels: []});
    if (url.endsWith("/xui") && init.method === "POST") writes.push(JSON.parse(String(init.body)));
    return Response.json(url.endsWith("/xui")
      ? { panels: [{ id: 1, name: "Lab", enabled: true, limit: 1, profile: "used", inboundId: 1, revision: "rev" }],
          profiles: ["office"], groups: [],
          targets: [
            { id: "office", revision: "r0" },
            { id: "gone", revision: null, unavailable: true, removalRevision: "rem-gone" },
            { id: "used", revision: "r1", editable: true, removalRevision: "rem-used" },
            { id: "readonly", revision: "r2", readOnly: true, removalRevision: "rem-ro" },
            { id: "assigned", revision: "r3", assigned: true, removalRevision: "rem-assigned" },
          ] }
      : { panels: [], users: [], total: 0 });
  });
  await act(async () => root.render(<Shell area="admin" brand={defaultBrand} signOut={async () => {}}>
    <AdminPage manage onSignOut={async () => {}} /></Shell>));
  await click("VPN-панели");
  const rows = [...host.querySelectorAll(".panel-target")];
  const row = (id: string) => rows.find(row => row.querySelector("strong")?.textContent === id)!;
  for (const id of ["office", "used", "readonly", "assigned"])
    expect([...row(id).querySelectorAll("button")].some(b => b.textContent === "Удалить профиль")).toBe(false);
  await act(async () => [...row("gone").querySelectorAll("button")]
    .find(b => b.textContent === "Удалить профиль")!.click());
  expect(row("gone").textContent).toContain("gone");
  expect(row("gone").textContent).toContain("локальная");
  expect(row("gone").textContent).toContain("не отзывается");
  await act(async () => [...row("gone").querySelectorAll("button")]
    .find(b => b.textContent === "Отмена")!.click());
  expect(row("gone").textContent).not.toContain("не отзывается");
  expect(writes).toEqual([]);
});

it("removes an unavailable local profile after confirmation and resets a stale form", async () => {
  vi.spyOn(navigator, "language", "get").mockReturnValue("en");
  let removed = false;
  let reads = 0;
  let release!: () => void;
  const pending = new Promise<void>(r => { release = r; });
  const writes: unknown[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.endsWith("/admin/panels")) return Response.json({panels: []});
    if (url.endsWith("/xui/profiles/remove")) {
      writes.push(JSON.parse(String(init.body)));
      await pending;
      removed = true;
      return Response.json({removed: true});
    }
    if (url.endsWith("/xui")) {
      reads++;
      return Response.json(removed
        ? { panels: [], profiles: ["office"], groups: [],
            targets: [{ id: "office", revision: "r1" }] }
        : { panels: [], profiles: ["office", "broken"], groups: [],
            targets: [{ id: "office", revision: "r1" },
              { id: "broken", revision: "r3", unavailable: true, removalRevision: "rem-3" }] });
    }
    return Response.json({ panels: [], users: [], total: 0 });
  });
  await act(async () => root.render(<Shell area="admin" brand={defaultBrand} signOut={async () => {}}>
    <AdminPage manage onSignOut={async () => {}} /></Shell>));
  await click("VPN panels");
  await click("New connection");
  const select = host.querySelector<HTMLSelectElement>(".panel-connection-form select")!;
  await act(async () => { select.value = "broken"; select.dispatchEvent(new Event("change", { bubbles: true })); });
  const target = [...host.querySelectorAll(".panel-target")]
    .find(t => t.querySelector("strong")?.textContent === "broken")!;
  await act(async () => [...target.querySelectorAll("button")]
    .find(b => b.textContent === "Remove profile")!.click());
  expect(target.textContent).toContain("broken");
  expect(target.textContent).toContain("local");
  expect(target.textContent).toContain("not revoked");
  const confirm = [...target.querySelectorAll("button")]
    .find(b => b.textContent === "Confirm removal")!;
  const cancel = [...target.querySelectorAll("button")].find(b => b.textContent === "Cancel")!;
  await act(async () => confirm.click());
  expect(writes).toEqual([{ profile: "broken", revision: "rem-3" }]);
  expect(confirm.disabled).toBe(true);
  expect(cancel.disabled).toBe(true);
  await act(async () => { release(); await new Promise(r => setTimeout(r, 0)); });
  expect(removed).toBe(true);
  expect(reads).toBeGreaterThan(1);
  expect([...host.querySelectorAll(".panel-target")]
    .some(t => t.querySelector("strong")?.textContent === "broken")).toBe(false);
  expect(host.querySelector(".panel-connection-form")).toBeNull();
  await click("New connection");
  const reset = host.querySelector<HTMLSelectElement>(".panel-connection-form select")!;
  expect(reset.value).toBe("office");
  expect([...reset.options].map(o => o.textContent)).not.toContain("broken");
  expect(host.textContent).not.toContain("Profile unavailable");
});

it("keeps the removal confirmation and shows a safe error when the server rejects it", async () => {
  vi.spyOn(navigator, "language", "get").mockReturnValue("en");
  const writes: unknown[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.endsWith("/admin/panels")) return Response.json({panels: []});
    if (url.endsWith("/xui/profiles/remove")) {
      writes.push(JSON.parse(String(init.body)));
      return Response.json({error: {code: "CONFLICT", message: "Stale secret detail", retryable: false, requestId: "req-1"}}, {status: 409});
    }
    return Response.json(url.endsWith("/xui")
      ? { panels: [], profiles: ["office"], groups: [],
          targets: [{ id: "portal", revision: "r2", editable: true, removalRevision: "rem-2" }] }
      : { panels: [], users: [], total: 0 });
  });
  await act(async () => root.render(<Shell area="admin" brand={defaultBrand} signOut={async () => {}}>
    <AdminPage manage onSignOut={async () => {}} /></Shell>));
  await click("VPN panels");
  const target = host.querySelector(".panel-target")!;
  await act(async () => [...target.querySelectorAll("button")]
    .find(b => b.textContent === "Remove profile")!.click());
  await act(async () => [...target.querySelectorAll("button")]
    .find(b => b.textContent === "Confirm removal")!.click());
  expect(writes).toEqual([{ profile: "portal", revision: "rem-2" }]);
  expect(host.textContent).toContain("Data has changed. Refresh the page.");
  expect(host.textContent).not.toContain("Stale secret detail");
  expect(target.textContent).toContain("not revoked");
  expect([...target.querySelectorAll("button")]
    .find(b => b.textContent === "Confirm removal")!.disabled).toBe(false);
});

it("shows connection removal only for disabled panels with an explicit null blocker and localizes blocked reasons", async () => {
  vi.spyOn(navigator, "language", "get").mockReturnValue("en");
  const group = { provider: "default", group: "vpn-users" };
  const panel = (id: number, name: string, enabled: boolean, removalBlocked?: "enabled" | "devices" | "jobs" | "assignments" | null) => ({
    id, name, enabled, revision: `rev-${id}`, profile: "office", inboundId: 1, limit: 1, ...group,
    ...(removalBlocked === undefined ? {} : { removalBlocked }),
  });
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.endsWith("/admin/panels")) return Response.json({ panels: [] });
    return Response.json(url.endsWith("/xui")
      ? { panels: [
          panel(1, "Ready", false, null),
          panel(2, "Enabled", true, null),
          panel(3, "Devices", false, "devices"),
          panel(4, "Jobs", false, "jobs"),
          panel(5, "Assigned", false, "assignments"),
          panel(6, "Legacy", false),
        ], profiles: ["office"], groups: [group] }
      : { panels: [], users: [], total: 0 });
  });
  await act(async () => root.render(<Shell area="admin" brand={defaultBrand} signOut={async () => {}}>
    <AdminPage manage onSignOut={async () => {}} /></Shell>));
  await click("VPN panels");
  const card = (name: string) => [...host.querySelectorAll(".panel-card")]
    .find(c => c.querySelector("strong")?.textContent === name)!;
  const buttons = (name: string) => [...card(name).querySelectorAll("button")].map(b => b.textContent);
  expect(buttons("Ready")).toContain("Delete connection");
  expect(buttons("Enabled")).not.toContain("Delete connection");
  expect(card("Enabled").textContent).toContain("Disable the connection before deleting it.");
  expect(buttons("Devices")).not.toContain("Delete connection");
  expect(card("Devices").textContent).toContain("Remove assigned devices before deleting the connection.");
  expect(buttons("Jobs")).not.toContain("Delete connection");
  expect(card("Jobs").textContent).toContain("pending jobs");
  expect(buttons("Assigned")).not.toContain("Delete connection");
  expect(card("Assigned").textContent).toContain("Reassign users before deleting the connection.");
  expect(buttons("Legacy")).not.toContain("Delete connection");
  expect(card("Legacy").textContent).not.toContain("before deleting");
});

it("confirms connection deletion by name in Russian and cancels without writing", async () => {
  vi.spyOn(navigator, "language", "get").mockReturnValue("ru");
  const group = { provider: "default", group: "vpn-users" };
  const base = { profile: "office", inboundId: 1, limit: 1, ...group };
  const writes: unknown[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.endsWith("/admin/panels")) return Response.json({ panels: [] });
    if (url.endsWith("/xui") && init.method === "POST") writes.push(JSON.parse(String(init.body)));
    return Response.json(url.endsWith("/xui")
      ? { panels: [
          { id: 1, name: "Lab", enabled: false, revision: "rev-1", removalBlocked: null, ...base },
          { id: 2, name: "Busy", enabled: false, revision: "rev-2", removalBlocked: "devices", ...base },
        ], profiles: ["office"], groups: [group] }
      : { panels: [], users: [], total: 0 });
  });
  await act(async () => root.render(<Shell area="admin" brand={defaultBrand} signOut={async () => {}}>
    <AdminPage manage onSignOut={async () => {}} /></Shell>));
  await click("VPN-панели");
  const card = (name: string) => [...host.querySelectorAll(".panel-card")]
    .find(c => c.querySelector("strong")?.textContent === name)!;
  expect(card("Busy").textContent).toContain("Снимите устройства с подключения перед удалением.");
  const lab = card("Lab");
  await act(async () => [...lab.querySelectorAll("button")]
    .find(b => b.textContent === "Удалить подключение")!.click());
  expect(lab.textContent).toContain("Профиль сервера и внешняя панель останутся");
  expect(lab.textContent).toContain("Локально удаляется только подключение");
  const input = lab.querySelector<HTMLInputElement>("input")!;
  const submit = [...lab.querySelectorAll("button")]
    .find(b => b.textContent === "Удалить подключение") as HTMLButtonElement;
  expect(submit.disabled).toBe(true);
  await act(async () => setInput(input, "Wrong"));
  expect(submit.disabled).toBe(true);
  await act(async () => setInput(input, "Lab"));
  expect(submit.disabled).toBe(false);
  await act(async () => [...lab.querySelectorAll("button")]
    .find(b => b.textContent === "Отмена")!.click());
  expect(lab.querySelector("input")).toBeNull();
  expect([...lab.querySelectorAll("button")]
    .some(b => b.textContent === "Удалить подключение")).toBe(true);
  expect(writes).toEqual([]);
});

it("deletes a connection by name after confirmation, stays busy and refreshes the catalog and list", async () => {
  vi.spyOn(navigator, "language", "get").mockReturnValue("en");
  const group = { provider: "default", group: "vpn-users" };
  const base = { profile: "office", inboundId: 1, limit: 1, ...group };
  const lab = { id: 1, name: "Lab", enabled: false, revision: "rev-1", removalBlocked: null, ...base };
  const keep = { id: 2, name: "Keep", enabled: false, revision: "rev-2", removalBlocked: null, ...base };
  let removed = false;
  let catalogReads = 0;
  let panelReads = 0;
  let release!: () => void;
  const pending = new Promise<void>(r => { release = r; });
  const writes: unknown[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.endsWith("/admin/panels")) {
      panelReads++;
      return Response.json({ panels: removed ? [] : [{ id: 1, name: "Lab", kind: "3xui", enabled: false, assignments: 0, queued: 0, issues: 0 }] });
    }
    if (url.endsWith("/xui/remove")) {
      writes.push(JSON.parse(String(init.body)));
      await pending;
      removed = true;
      return Response.json({ removed: true });
    }
    if (url.endsWith("/xui")) {
      catalogReads++;
      return Response.json({ panels: removed ? [keep] : [lab, keep], profiles: ["office"], groups: [group] });
    }
    return Response.json({ panels: [], users: [], total: 0 });
  });
  await act(async () => root.render(<Shell area="admin" brand={defaultBrand} signOut={async () => {}}>
    <AdminPage manage onSignOut={async () => {}} /></Shell>));
  await click("VPN panels");
  const beforePanels = panelReads;
  const beforeCatalog = catalogReads;
  const card = (name: string) => [...host.querySelectorAll(".panel-card")]
    .find(c => c.querySelector("strong")?.textContent === name)!;
  const labCard = card("Lab");
  await act(async () => [...labCard.querySelectorAll("button")]
    .find(b => b.textContent === "Delete connection")!.click());
  const input = labCard.querySelector<HTMLInputElement>("input")!;
  expect(labCard.textContent).toContain("removed locally");
  expect(labCard.textContent).toContain("server profile");
  expect(labCard.textContent).toContain("external panel remain");
  await act(async () => setInput(input, "Lab"));
  const form = input.form!;
  await act(async () => form.requestSubmit());
  expect(writes).toEqual([{ id: 1, revision: "rev-1" }]);
  expect(input.disabled).toBe(true);
  expect([...form.querySelectorAll("button")].every(b => b.disabled)).toBe(true);
  await act(async () => { release(); await new Promise(r => setTimeout(r, 0)); });
  expect(removed).toBe(true);
  expect(panelReads).toBeGreaterThan(beforePanels);
  expect(catalogReads).toBeGreaterThan(beforeCatalog);
  expect([...host.querySelectorAll(".panel-card")].some(c => c.querySelector("strong")?.textContent === "Lab")).toBe(false);
  expect(card("Keep").textContent).toContain("Keep");
  expect(host.textContent).not.toContain("removed locally");
});

it("keeps the connection deletion form open and shows a safe error when rejected", async () => {
  vi.spyOn(navigator, "language", "get").mockReturnValue("en");
  const group = { provider: "default", group: "vpn-users" };
  const writes: unknown[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.endsWith("/admin/panels")) return Response.json({ panels: [] });
    if (url.endsWith("/xui/remove")) {
      writes.push(JSON.parse(String(init.body)));
      return Response.json({ error: { code: "CONFLICT", message: "Secret internal detail", retryable: false, requestId: "req-2" } }, { status: 409 });
    }
    return Response.json(url.endsWith("/xui")
      ? { panels: [{ id: 3, name: "Portal", enabled: false, revision: "rev-3", removalBlocked: null,
          profile: "office", inboundId: 1, limit: 1, ...group }], profiles: ["office"], groups: [group] }
      : { panels: [], users: [], total: 0 });
  });
  await act(async () => root.render(<Shell area="admin" brand={defaultBrand} signOut={async () => {}}>
    <AdminPage manage onSignOut={async () => {}} /></Shell>));
  await click("VPN panels");
  const card = host.querySelector(".panel-card")!;
  await act(async () => [...card.querySelectorAll("button")]
    .find(b => b.textContent === "Delete connection")!.click());
  const input = card.querySelector<HTMLInputElement>("input")!;
  await act(async () => setInput(input, "Portal"));
  await act(async () => input.form!.requestSubmit());
  expect(writes).toEqual([{ id: 3, revision: "rev-3" }]);
  expect(host.textContent).toContain("Data has changed. Refresh the page.");
  expect(host.textContent).not.toContain("Secret internal detail");
  expect(card.querySelector("input")).not.toBeNull();
  expect(input.disabled).toBe(false);
  expect([...card.querySelectorAll("button")].every(b => !b.disabled)).toBe(true);
});

it("requires a deliberate replacement when the saved inbound disappeared", async () => {
  vi.spyOn(navigator, "language", "get").mockReturnValue("en");
  document.body.append(host);
  const group = {provider: "default", group: "vpn-users"};
  const panel = {...group, id: 1, name: "Lab", enabled: false, limit: 1, profile: "office", inboundId: 7, revision: "rev"};
  const saved: unknown[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.endsWith("/admin/panels")) return Response.json({panels: []});
    if (url.endsWith("/xui") && init.method === "POST") saved.push(JSON.parse(String(init.body)));
    return Response.json(url.endsWith("/probe")
      ? {version: "3.12.0", total: 1, inbounds: [{id: 9, port: 443}]}
      : {panels: [panel], profiles: ["office"], groups: [group], users: [], total: 0});
  });
  await act(async () => root.render(<Shell area="admin" brand={defaultBrand} signOut={async () => {}}>
    <AdminPage manage onSignOut={async () => {}} /></Shell>));
  await click("VPN panels");
  await click("Edit");
  await click("Check connection");
  const button = [...host.querySelectorAll("button")].find(b => b.textContent === "Save and enable")!;
  expect(button.disabled).toBe(true);
  expect(host.textContent).toContain("#7 is unavailable");
  const select = button.form!.querySelector<HTMLSelectElement>('select:has(option[value="9"])')!;
  await act(async () => { select.value = "9"; select.dispatchEvent(new Event("change", {bubbles:true})); });
  await click("Save and enable");
  expect(saved).toEqual([{...panel, accessGroups:[group], enabled:true, inboundId:9}]);
});

it("defaults a new panel to All and allows explicit IdP group selection", async () => {
  vi.spyOn(navigator, "language", "get").mockReturnValue("en");
  document.body.append(host);
  const all = {provider:"*",group:"All"};
  const managers = {provider:"default",group:"Managers"};
  let payload: Record<string, unknown> | undefined;
  vi.stubGlobal("fetch", async (url:string, init:RequestInit) => {
    if (url.endsWith("/admin/panels")) return Response.json({panels:[]});
    if (url.endsWith("/xui/probe")) return Response.json({version:"3.12.0",total:1,inbounds:[{id:3,port:443}]});
    if (url.endsWith("/xui") && init.method==="POST") {
      payload=JSON.parse(String(init.body));
      return Response.json({id:1,revision:"new-rev"});
    }
    return Response.json({panels:[],profiles:["office"],groups:[all,managers],users:[],total:0});
  });
  await act(async () => root.render(<Shell area="admin" brand={defaultBrand} signOut={async()=>{}}>
    <AdminPage manage onSignOut={async()=>{}} /></Shell>));
  await click("VPN panels");
  await click("New connection");
  expect(host.textContent).toContain("All allowed users");
  const checks = [...host.querySelectorAll<HTMLInputElement>('.group-picker input[type="checkbox"]')];
  expect(checks.map(input=>input.checked)).toEqual([true,false]);
  await act(async()=>checks[0]!.click());
  await act(async()=>checks[1]!.click());
  expect(checks.map(input=>input.checked)).toEqual([false,true]);
  expect(payload).toBeUndefined();
});

it("lists named user connections with labeled fields before server profiles and hides the form by default", async () => {
  vi.spyOn(navigator, "language", "get").mockReturnValue("en");
  document.body.append(host);
  const group = {provider:"default",group:"Managers"};
  const all = {provider:"*",group:"All"};
  const panel = {id:3,name:"Lab",enabled:true,limit:7,profile:"office",inboundId:14,
    protocol:"CSQTT",native:true as const,accessGroups:[group],revision:"rev"};
  vi.stubGlobal("fetch", async (url:string) => Response.json(url.endsWith("/admin/panels")
    ? {panels:[]}
    : url.endsWith("/xui")
      ? {panels:[panel],profiles:["office"],groups:[all,group],
          targets:[{id:"office",revision:"r"},{id:"portal",revision:"r2",editable:true}]}
      : {panels:[],users:[],total:0}));
  await act(async()=>root.render(<Shell area="admin" brand={defaultBrand} signOut={async()=>{}}>
    <AdminPage manage onSignOut={async()=>{}} /></Shell>));
  await click("VPN panels");
  expect(host.textContent).toContain("New connection");
  expect([...host.querySelectorAll("button")].some(b=>b.textContent==="Check connection")).toBe(false);
  expect(host.querySelector<HTMLInputElement>('input[name="native"]')).toBeNull();
  const connections = host.textContent!.indexOf("User connections");
  const server = host.textContent!.indexOf("Server profiles");
  expect(connections).toBeGreaterThan(-1);
  expect(server).toBeGreaterThan(connections);
  const card = host.querySelector(".panel-card")!;
  expect(card.querySelector("strong")?.textContent).toBe("Lab");
  expect([...card.querySelectorAll("dt")].map(n=>n.textContent)).toEqual(
    ["Connection profile","Inbound","Groups","Device limit","Status"]);
  expect([...card.querySelectorAll("dd")].map(n=>n.textContent)).toEqual(
    ["office","CSQTT Native #14","default / Managers","7","Enabled"]);
  const actions = card.querySelector('[role="group"]')!;
  expect([...actions.querySelectorAll("button")].map(b=>b.textContent)).toEqual(["Rename","Edit","Disable"]);
  const targets = [...host.querySelectorAll(".panel-target")];
  const office = targets.find(t=>t.querySelector("strong")?.textContent==="office")!;
  const portal = targets.find(t=>t.querySelector("strong")?.textContent==="portal")!;
  expect(office.textContent).toContain("Static profile");
  expect([...office.querySelectorAll("button")].some(b=>b.textContent==="LucX services")).toBe(false);
  expect(portal.textContent).not.toContain("Static profile");
  expect(portal.textContent).toContain("LucX services");
});

it("opens a titled edit form with cancellable focus and separated connection and access sections", async () => {
  vi.spyOn(navigator, "language", "get").mockReturnValue("en");
  document.body.append(host);
  const group = {provider:"default",group:"vpn-users"};
  const panel = {id:1,name:"Lab",enabled:false,limit:1,profile:"office",inboundId:7,revision:"rev",...group};
  const scroll = vi.fn();
  const previous = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {configurable:true,writable:true,value:scroll});
  try {
    vi.stubGlobal("fetch", async (url:string) => Response.json(url.endsWith("/admin/panels")
      ? {panels:[]}
      : {panels:[panel],profiles:["office"],groups:[group],users:[],total:0}));
    await act(async()=>root.render(<Shell area="admin" brand={defaultBrand} signOut={async()=>{}}>
      <AdminPage manage onSignOut={async()=>{}} /></Shell>));
    await click("VPN panels");
    const trigger = [...host.querySelectorAll("button")].find(b=>b.textContent==="New connection")!;
    await act(async()=>{trigger.focus();trigger.click();});
    const title = host.querySelector<HTMLHeadingElement>(".panel-form-head h3")!;
    expect(title.textContent).toBe("New connection");
    expect(document.activeElement).toBe(title);
    expect(scroll).toHaveBeenCalled();
    const form = title.closest("form")!;
    const legends = [...form.querySelectorAll("legend")].map(l=>l.textContent);
    expect(legends).toContain("Connection");
    expect(legends).toContain("Access and limit");
    const checkbox = form.querySelector<HTMLInputElement>(".group-picker input[type=checkbox]")!;
    expect(checkbox.closest("label.check-row")).not.toBeNull();
    expect(checkbox.nextElementSibling?.tagName).toBe("SPAN");
    await click("Cancel");
    expect(host.querySelector(".panel-connection-form")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    const editTrigger = [...host.querySelectorAll("button")].find(b=>b.textContent==="Edit")!;
    await click("Edit");
    const editTitle = host.querySelector<HTMLHeadingElement>(".panel-form-head h3")!;
    expect(editTitle.textContent).toBe("Edit: Lab");
    expect(document.activeElement).toBe(editTitle);
    await click("Cancel");
    expect(host.querySelector(".panel-connection-form")).toBeNull();
    expect(document.activeElement).toBe(editTrigger);
  } finally {
    if (previous) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", previous);
    else delete (HTMLElement.prototype as unknown as {scrollIntoView?: unknown}).scrollIntoView;
  }
});

it("renames an offline panel without enabling it or sending its policy", async () => {
  vi.spyOn(navigator, "language", "get").mockReturnValue("en");
  document.body.append(host);
  const writes: unknown[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (init.method === "POST") writes.push([url.split("/").pop(), JSON.parse(String(init.body))]);
    if (url.endsWith("/admin/panels")) return Response.json({panels: []});
    return Response.json({panels: [{id: 4, name: "Offline", enabled:false, revision:"rev", profile:"gone"}],
      profiles: ["office"], groups: [], users: [], total: 0});
  });
  await act(async () => root.render(<Shell area="admin" brand={defaultBrand} signOut={async () => {}}>
    <AdminPage manage onSignOut={async () => {}} /></Shell>));
  await click("VPN panels");
  expect(host.textContent).toContain("Rename");
  await click("Rename");
  const field = host.querySelector<HTMLInputElement>('input[name="panelName"]')!;
  field.value = "New name";
  await click("Save name");
  expect(writes).toEqual([["rename", {id:4, revision:"rev", name:"New name"}]]);
});

it("lets only an administrator probe a registered 3X-UI profile", async () => {
  vi.spyOn(navigator, "language", "get").mockReturnValue("en");
  vi.stubGlobal("fetch", async (url: string) =>
    Response.json(
      url.endsWith("/probe")
        ? { version:"3.14.0-lucx.451", lastTested:"3.13.5-lucx.435", tested:false, total:3, inbounds: [{ id: 9, port: 443, protocol:"VLESS" },{id:14,port:46000,protocol:"CSQTT",native:true}],
            inventory:[{id:14,port:46000,protocol:"CSQTT",native:true},{id:9,port:443,protocol:"VLESS",remark:"Local"},{id:10,port:445,protocol:"VLESS",remark:"Branch",reason:"remote"}] }
        : url.endsWith("/xui")
          ? {
              panels: [],
              profiles: ["office"],
              groups: [{ provider: "default", group: "vpn-users" }],
            }
          : {
              panels: [],
              users: [],
              total: 0,
              pending: 0,
              failed: 0,
              blocked: 0,
            },
    ),
  );
  await act(async () =>
    root.render(
      <Shell area="admin" brand={defaultBrand} signOut={async () => {}}>
        <AdminPage manage onSignOut={async () => {}} />
      </Shell>,
    ),
  );
  await click("VPN panels");
  await click("New connection");
  expect(host.textContent).toContain("office");
  await click("Check connection");
  expect(host.textContent).toContain("LucX 3.14.0-lucx.451");
  expect(host.textContent).toContain("Last tested: 3.13.5-lucx.435");
  expect(host.textContent).toContain("This version has not been tested");
  expect(host.textContent).toContain("VLESS #9");
  expect(host.textContent).toContain("Branch");
  const select=host.querySelector<HTMLOptionElement>('option[value="14"]')!.parentElement as HTMLSelectElement;
  await act(async()=>{select.value="14";select.dispatchEvent(new Event("change",{bubbles:true}));});
  expect(host.textContent).toContain("CSQTT Native");
  expect(host.textContent).toContain("CSQTT panel API");
  expect(host.textContent).toContain("manual");
  expect(host.querySelector<HTMLInputElement>('input[name="native"]')?.required).toBe(true);
  expect(host.textContent).not.toContain("admin-scope token");
  expect(host.querySelector<HTMLOptionElement>('option[value="10"]')?.disabled).toBe(true);
});

it("describes the LucX version format instead of listing a fixed allowlist", async () => {
  vi.spyOn(navigator, "language", "get").mockReturnValue("en");
  vi.stubGlobal("fetch", async (url: string) => Response.json(
    url.endsWith("/probe")
      ? {error:{code:"BACKEND_UNSUPPORTED",message:"XUI_VERSION"}}
      : url.endsWith("/xui")
        ? {panels:[],profiles:["office"],groups:[{provider:"default",group:"vpn-users"}]}
        : {panels:[],users:[],total:0,pending:0,failed:0,blocked:0},
    url.endsWith("/probe") ? {status:400} : undefined,
  ));
  await act(async () => root.render(<Shell area="admin" brand={defaultBrand} signOut={async () => {}}>
    <AdminPage manage onSignOut={async () => {}} /></Shell>));
  await click("VPN panels");
  await click("New connection");
  await click("Check connection");
  expect(host.textContent).toContain("x.y.z-lucx.N");
  expect(host.textContent).not.toContain("3.12.0-lucx.431");
});

import { Devices } from "../src/features/Devices";
it("reveals a CSQTT URI as QR and text only on demand", async () => {
  const url = "csqtt://" + "Ab9_-".repeat(90);
  const fetchLink = vi.fn(async () => Response.json({url}));
  vi.stubGlobal("fetch",fetchLink);
  await act(async()=>root.render(<Devices allowed devices={[{id:7,title:"Lab",protocol:"CSQTT",available:true}]}/>));
  expect(fetchLink).not.toHaveBeenCalled();
  const toggle = host.querySelector<HTMLButtonElement>(".device button")!;
  await act(async()=>toggle.click());
  expect(host.querySelector("code")?.textContent).toBe(url);
  expect(host.querySelector('svg[role="img"]')).not.toBeNull();
  expect(host.querySelector("a")).toBeNull();
  await act(async()=>toggle.click());
  expect(host.textContent).not.toContain(url);
});
it.each([["VLESS","csqtt://"+"a".repeat(64)],["CSQTT","csqtt://bad"],["CSQTT","javascript:alert(1)"],["CSQTT","csqtt://"+"a".repeat(2041)]])("rejects mismatched or unsafe device links for %s",async(protocol,url)=>{
  vi.stubGlobal("fetch",async()=>Response.json({url}));
  await act(async()=>root.render(<Devices allowed devices={[{id:7,title:"Lab",protocol,available:true}]}/>));
  await act(async()=>host.querySelector<HTMLButtonElement>(".device button")!.click());
  expect(host.querySelector('[role="alert"]')).not.toBeNull();
  expect(host.textContent).not.toContain(url);
});
it("opens a file only on demand and drops its download on hide", async () => {
  const fetchFile = vi.fn(async () => Response.json({format:"file",content:"fixture-only"}));
  vi.stubGlobal("fetch",fetchFile);
  const revoke = vi.fn();
  const original = URL;
  vi.stubGlobal("URL",class extends original { static createObjectURL=()=>"blob:fixture"; static revokeObjectURL=revoke; });
  await act(async()=>root.render(<Devices allowed devices={[{id:7,title:"Lab",protocol:"demo",available:true,format:"file"}]}/>));
  expect(fetchFile).not.toHaveBeenCalled();
  expect(host.textContent).toContain("Показать файл");
  await click("Показать файл");
  expect(host.querySelector("a[download]")?.getAttribute("href")).toBe("blob:fixture");
  expect(host.textContent).not.toContain("fixture-only");
  await act(async()=>host.querySelector<HTMLButtonElement>(".device button")!.click());
  expect(revoke).toHaveBeenCalledWith("blob:fixture");
});

it("refreshes a reserved device after issue without revealing its secret", async () => {
  vi.useFakeTimers();
  try {
    document.body.append(host);
    const device = { id: 8, title: "Laptop" };
    let reserved = false, issued = false, reveals = 0, polls = 0;
    const actions: string[] = [];
    const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
    vi.stubGlobal("confirm", confirm);
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url.endsWith("/access")) return Response.json({ allowed: true, status: issued ? "ACTIVE" : "PROVISIONING" });
      if (url.endsWith("/api/me/devices")) {
        if (init?.method === "POST") {
          reserved = true;
          return Response.json(device, { status: 201 });
        }
        return Response.json({ panels: [{ backendId: 7, name: "Office", limit: 1,
          used: Number(reserved), issued: issued ? [device] : [], devices: reserved && !issued ? [device] : [] }] });
      }
      if (url.endsWith("/subscriptions")) {
        polls++;
        return Response.json({ devices: issued ? [{ ...device, available: true, protocol: "VLESS" }] : [] });
      }
      if (url.endsWith("/8/rotate") || url.endsWith("/8/remove")) {
        actions.push(`${init?.method} ${url.split("/").pop()}`);
        return Response.json({ accepted: true }, { status: 202 });
      }
      if (url.endsWith("/reveal")) reveals++;
      return Response.json({ identities: [] });
    });
    await click("Обновить");
    host.querySelector<HTMLInputElement>(".slots input")!.value = device.title;
    await act(async () => host.querySelector<HTMLButtonElement>(".slots form button")!.click());
    expect(host.querySelector(".slots")?.textContent).toContain(device.title);
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(host.textContent).not.toContain("Показать QR и ссылку");
    issued = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(host.textContent).toContain("Показать QR и ссылку");
    expect(host.querySelector(".slots")?.textContent).not.toContain("Снять заявку");
    const done = polls;
    await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
    expect(polls).toBe(done);
    await click("Удалить устройство");
    expect(actions).toEqual([]);
    await click("Перевыпустить ключ");
    expect(actions).toEqual(["POST rotate"]);
    await click("Удалить устройство");
    expect(actions).toEqual(["POST rotate", "POST remove"]);
    expect(reveals).toBe(0);
  } finally { host.remove(); vi.useRealTimers(); }
});

it("explains pending device setup without offering a credential", async () => {
  vi.stubGlobal("fetch", async (url: string) =>
    Response.json(
      url.endsWith("/access")
        ? { allowed: true, status: "PROVISIONING" }
        : url.endsWith("/api/me/devices")
          ? {
              panels: [
                {
                  backendId: 7,
                  name: "Office",
                  limit: 1,
                  used: 1,
                  devices: [{ id: 2, title: "Phone" }],
                },
              ],
            }
          : url.endsWith("/subscriptions")
            ? { devices: [] }
            : url.endsWith("/identities")
              ? { identities: [] }
              : {
                  user: { id: 5, role: "USER", displayName: "Employee" },
                  csrfToken: "test",
                },
    ),
  );
  await click("Обновить");
  expect(host.textContent).toContain("Phone");
  expect(host.textContent).toContain("После выдачи подписка появится");
  expect(host.querySelector('.flow-steps')?.getAttribute("aria-label")).toBe("Шаги подключения");
  expect(host.textContent).toContain("Следующий шаг: добавьте устройство");
  expect(host.querySelector(".secret")).toBeNull();
});

it("shows a localized revocation error and stops pending polling", async () => {
  vi.useFakeTimers();
  try {
    let deviceLoads = 0;
    let subscriptionLoads = 0;
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.endsWith("/api/providers")) return Response.json({providers:[{id:"default",name:"Default"}]});
      if (url.endsWith("/access")) return Response.json({allowed:true,status:"ACTIVE",matchedGroup:"team"});
      if (url.endsWith("/api/me/devices")) {
        deviceLoads++;
        return Response.json({panels:[{backendId:7,name:"Office",limit:1,used:1,devices:[],
          issued:[{id:8,title:"Laptop",pending:true,revocationError:"PANEL_REMOVED_UNVERIFIED"}]}]});
      }
      if (url.endsWith("/subscriptions")) {subscriptionLoads++; return Response.json({devices:[]});}
      if (url.endsWith("/identities")) return Response.json({identities:[]});
      return Response.json({user:{id:123,displayName:"Tester",role:"USER",status:"ACTIVE"},csrfToken:"test"});
    });
    await click("Обновить");
    expect(host.querySelector(".slots [role=alert]")?.textContent).toContain(strings("ru").t("err_PANEL_REMOVED_UNVERIFIED"));
    expect(host.textContent).toContain("Laptop");
    expect(host.textContent).not.toContain("PANEL_REMOVED_UNVERIFIED");
    expect(host.textContent).not.toContain(strings("ru").t("x_wait"));
    const devices = deviceLoads;
    const subscriptions = subscriptionLoads;
    await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
    expect(deviceLoads).toBe(devices);
    expect(subscriptionLoads).toBe(subscriptions);
  } finally { vi.useRealTimers(); }
});

it("C1 shows platform steps and honest readiness without a subscription", async () => {
  vi.stubGlobal("fetch", async (url: string) =>
    Response.json(
      url.endsWith("/access")
        ? { allowed: true, status: "PROVISIONING" }
        : url.endsWith("/api/me/devices")
          ? {
              panels: [
                {
                  name: "Office",
                  backendId: 2,
                  used: 1,
                  limit: 1,
                  devices: [{ id: 1, title: "Notebook" }],
                },
              ],
            }
          : { devices: [] },
    ),
  );
  await click("Обновить");
  expect(host.querySelector("meter")?.value).toBe(1);
  expect(host.textContent).toContain("Лимит исчерпан");
  await click("Android");
  expect(host.textContent).toContain("системный запрос Android");
  await click("Windows");
  expect(host.textContent).toContain("Ctrl + V");
  expect(host.querySelector(".secret")).toBeNull();
});

it("C2 narrows recent events without exposing settings to operators", async () => {
  await openAdmin();
  vi.stubGlobal("fetch", async () =>
    Response.json({
      events: [
        { action: "login-ok", success: true },
        { action: "sync-fail", success: false },
      ],
    }),
  );
  await click("Аудит");
  expect(host.textContent).not.toContain("Оформление портала");
  expect(host.textContent).toContain("login-ok");
  expect(host.querySelector(".rail [aria-current=page]")?.textContent).toBe(
    "Аудит",
  );
  await click("Только ошибки");
  expect(host.textContent).not.toContain("login-ok");
  expect(host.textContent).toContain("sync-fail");
});

it("C3 previews validated organization settings for ADMIN only", async () => {
  await openAdmin();
  await act(async () =>
    root.render(<AdminPage manage onSignOut={async () => {}} />),
  );
  expect(host.textContent).toContain("Оформление портала");
  await click("Оформление портала");
  const form = host.querySelector("form")!;
  const field = form.elements.namedItem("productName") as HTMLInputElement;
  field.value = "Test Company";
  (form.elements.namedItem("ru") as HTMLTextAreaElement).value="Филиал";
  await act(async () => form.requestSubmit());
  expect(host.querySelector("output")?.textContent).toContain("Test Company");
  expect(host.querySelector("output")?.textContent?.match(/Филиал/g)).toHaveLength(2);
  field.value = "<bad>";
  await act(async () => form.requestSubmit());
  expect(host.querySelector("output")).toBeNull();
  expect(host.querySelector("[role=alert]")).toBeTruthy();
});

import { BrandEditor } from '../src/features/BrandEditor';
it('previews both accents with specific warnings, but only exports readable palettes', async () => {
  await act(async () => root.render(<Shell area="admin" brand={{...defaultBrand,revision:7}} signOut={async()=>{}}><BrandEditor/></Shell>));
  // Native submit buttons only activate connected forms in jsdom.
  document.body.append(host);
  const form = host.querySelector('form')!;
  const field = (name:string) => form.elements.namedItem(name) as HTMLInputElement;
  field('productName').value = 'Portal';
  field('organizationName').value = 'Acme';
  field('light').value = '#003322';
  field('dark').value = '#142528';
  await click('Предпросмотр');
  const samples = host.querySelectorAll('output span');
  expect(samples).toHaveLength(2);
  expect(samples[1].textContent).toContain('PortalAcme');
  expect(samples[1].style.color).toBe('rgb(20, 37, 40)');
  expect(field('dark').getAttribute('aria-invalid')).toBe('true');
  expect(host.textContent).toContain('светлее');
  expect(host.textContent).not.toContain('Проверьте название');
  expect(host.textContent).not.toContain('Опубликовать');
  expect(host.textContent).not.toContain('Скачать config.json');
  field('light').value = '#ffffff';
  field('dark').value = '#99eeff';
  await click('Предпросмотр');
  expect(host.textContent).toContain('темнее');
  expect(host.textContent).not.toContain('светлее');
  await click('Исправить контраст');
  expect(field('dark').value).toBe('#99eeff');
  expect(field('light').value).not.toBe('#ffffff');
  expect(host.querySelector('[role=alert]')).toBeNull();
  expect(host.textContent).toContain('Опубликовать');
  expect(host.textContent).toContain('Скачать config.json');
});
it('C3 publishes after preview, shows conflict alert and keeps draft',async()=>{
 const calls:RequestInit[]=[];
 vi.stubGlobal('fetch',async(url:string,init:RequestInit)=>{
 if(url.endsWith('/admin/branding')&&init.method==='POST'){calls.push(init);return Response.json({error:{code:'CONFLICT',message:'stale'}},{status:409})}
 if(url.endsWith('/admin/branding'))return Response.json({revision:8,settings:null});
 return Response.json({users:[],total:0,pending:0,failed:0,blocked:0})});
 await act(async()=>root.render(<Shell area="admin" brand={{...defaultBrand,revision:7,published:true}} signOut={async()=>{}}><AdminPage manage onSignOut={async()=>{}}/></Shell>));
 await click('Оформление портала');
 expect(host.textContent).not.toContain('Опубликовать');
 const form3=host.querySelector('form')!;
 (form3.elements.namedItem('supportUrl') as HTMLInputElement).value='https://help.example.org/';
 (form3.elements.namedItem('instructionsUrl') as HTMLInputElement).value='https://docs.example.org/';
 (form3.elements.namedItem('light') as HTMLInputElement).value='#003322';
 await act(async()=>form3.requestSubmit());
 expect(host.querySelector('output')).toBeTruthy();
 expect(host.textContent).toContain('Опубликовать');
 expect(calls).toHaveLength(0);
 await click('Опубликовать');expect(calls).toHaveLength(1);
 expect(JSON.parse(String(calls[0].body))).toMatchObject({revision:7,settings:{productName:'The One VPN',supportUrl:'https://help.example.org/',instructionsUrl:'https://docs.example.org/',light:'#003322'}});
 expect(host.querySelector('[role=alert]')?.textContent).toContain('Версия изменилась');
 expect(host.querySelector('output')).toBeTruthy();
});
it('shows the build version and local password form in security',async()=>{
  vi.stubGlobal('fetch',async()=>Response.json({revision:1,limitSeconds:null,serverSeconds:3600,effectiveSeconds:3600}));
  await act(async()=>root.render(<Shell area="admin" brand={defaultBrand} signOut={async()=>{}}><AdminPage manage onSignOut={async()=>{}}/></Shell>));
  await click('Безопасность');
  expect(host.querySelector('footer')?.textContent).toMatch(/v\d+\.\d+\.\d+/);
  expect(host.querySelectorAll('input[type=password]')).toHaveLength(3);
});
it('offers local admin login without a provider', async () => {
  vi.stubGlobal('fetch', async (url: string) => url.endsWith('/api/providers')
    ? Response.json({providers:[]}) : Response.json({}, {status:401}));
  await click('Обновить');
  expect(host.querySelector<HTMLInputElement>('input[name=username]')?.value).toBe('admin');
  const field = host.querySelector<HTMLInputElement>('input[type=password]')!;
  field.value = 'test-only';
  vi.stubGlobal('fetch', async () => Response.json({error:{code:'LOGIN_ORIGIN_MISMATCH',message:'Rejected'}},{status:403}));
  await act(async () => host.querySelector('form')!.requestSubmit());
  expect(host.textContent).toContain('PUBLIC_URL');
  expect(host.textContent).not.toContain('Проверьте пароль');
});

it('portal admin grant requires admin confirmation and refreshes role',async()=>{
 const fetcher=await openAdmin();
 const original=fetcher.getMockImplementation()!;
 const writes:unknown[]=[];
 const updatedAt='2026-12-25T00:00:00.000Z';
 fetcher.mockImplementation(async(url,init)=>{
   if(url.endsWith('/42/admin-rights')){
     writes.push(JSON.parse(String(init?.body)));
     return Response.json({userId:42,role:'ADMIN',manualAdmin:true});
   }
   if(url.endsWith('/42'))return Response.json({id:42,displayName:'Test Admin',role:writes.length?'ADMIN':'USER',manualAdmin:!!writes.length,canChangeAdmin:true,updatedAt,groups:[],backendUsers:[],devices:[],recentJobs:[]});
   return original(url,init);
 });
 await click('Детали');expect(host.textContent).not.toContain('Назначить администратором');
 await act(async()=>root.render(<AdminPage manage onSignOut={async()=>{}}/>));
 expect(host.textContent).toContain('Назначить администратором');
 await click('Назначить администратором');expect(writes).toHaveLength(0);
 expect(host.querySelector('[role=alertdialog]')?.textContent).toContain('Test Admin');
 await click('Подтвердить');expect(writes).toEqual([{grant:true,expectedUpdatedAt:updatedAt}]);
 await click('Детали');expect(host.textContent).toContain('Снять права администратора');
});
