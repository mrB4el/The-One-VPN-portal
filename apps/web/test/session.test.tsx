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
  vi.unstubAllGlobals();vi.restoreAllMocks();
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
async function openAdmin() {
  const row = {id: 42, displayName:'Test Admin', email:null, status:'ACTIVE', groups:[], devices:[], recentJobs:[], backendUsers:[]};
  const fetcher = vi.fn(async (url: string, _init?: RequestInit) => {
    if(url.endsWith('/summary'))return Response.json({total:1,blocked:0,pending:0,failed:0});
    if (url.includes('/jobs')) return Response.json({jobs:[]});
    if (url.endsWith('/resync')) throw new Error('network');
    if (url.endsWith('/42')) return Response.json(row);
    return Response.json({users:[row],total:1});
  });
  vi.stubGlobal('fetch', fetcher);
  await act(async () => root.render(<AdminPage onSignOut={async () => {}}/>));
  return fetcher;
}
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
