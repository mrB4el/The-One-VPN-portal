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

import { Shell } from '../src/ui';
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

it("lets only an administrator probe a registered 3X-UI profile", async () => {
  vi.spyOn(navigator, "language", "get").mockReturnValue("en");
  vi.stubGlobal("fetch", async (url: string) =>
    Response.json(
      url.endsWith("/probe")
        ? { inbounds: [{ id: 9, port: 443 }] }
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
  expect(host.textContent).toContain("office");
  await click("Check connection");
  expect(host.textContent).toContain("VLESS #9");
});

it("labels local device slots and never offers a credential on a strict refusal", async () => {
  vi.stubGlobal("fetch", async (url: string) =>
    Response.json(
      url.endsWith("/access")
        ? { allowed: true, status: "PROVISIONING" }
        : url.endsWith("/xui-devices")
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
  expect(host.textContent).toContain("Доступ не выдан");
  expect(host.querySelector(".secret")).toBeNull();
});
