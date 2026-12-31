import { describe, it, expect, vi } from "vitest";
import { loadConfig } from "../../src/config.js";
import { loadDirectories } from "../../src/providers/directory/registry.js";
import { createDirectory } from "../../src/providers/directory/client.js";

const TENANT = "11111111-1111-1111-1111-111111111111";
const CLIENT = "22222222-2222-2222-2222-222222222222";
const USER = "33333333-3333-3333-3333-333333333333";

function okAuthentik(body: unknown) {
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    expect(url).toContain("/api/v3/core/users/");
    expect(init?.headers).toMatchObject({ Authorization: "Bearer fixture" });
    expect(init).toMatchObject({ redirect: "error" });
    return Response.json(body);
  };
}

function okGraph(body: unknown, id: string) {
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    expect(url).toContain(`users/${id}`);
    expect(url).toContain("$select=id,accountEnabled");
    expect(init?.headers).toMatchObject({ Authorization: "Bearer fixture-token" });
    expect(init).toMatchObject({ redirect: "error" });
    return Response.json(body);
  };
}

describe("authentik adapter", () => {
  function make(fetch: typeof globalThis.fetch) {
    return createDirectory({ kind: "authentik", origin: "https://sso.example.test", token: "fixture" }, fetch);
  }



  it("maps is_active true/false to ACTIVE/DISABLED", async () => {
    const fetch = vi.fn(okAuthentik({ pk: 42, is_active: true }));
    await expect(make(fetch).lookup("42")).resolves.toBe("ACTIVE");
    fetch.mockImplementation(okAuthentik({ pk: 42, is_active: false }));
    await expect(make(fetch).lookup("42")).resolves.toBe("DISABLED");
  });

  it("requests redirect:error on the user fetch", async () => {
    const fetch = vi.fn(okAuthentik({ pk: 42, is_active: true }));
    await make(fetch).lookup("42");
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0][1]).toMatchObject({ redirect: "error" });
  });

  it("returns UNKNOWN for invalid ids without calling fetch", async () => {
    const fetch = vi.fn(okAuthentik({ pk: 42, is_active: true }));
    for (const bad of ["", "42x", "-1", "1.5", "0"]) {
      await expect(make(fetch).lookup(bad)).resolves.toBe("UNKNOWN");
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("returns UNKNOWN when pk mismatches the requested id", async () => {
    const fetch = vi.fn(okAuthentik({ pk: 7, is_active: true }));
    await expect(make(fetch).lookup("42")).resolves.toBe("UNKNOWN");
  });

  it("returns UNKNOWN when is_active is not a boolean", async () => {
    const fetch = vi.fn(okAuthentik({ pk: 42, is_active: "true" }));
    await expect(make(fetch).lookup("42")).resolves.toBe("UNKNOWN");
  });

  it("returns UNKNOWN for HTTP 403/404/500", async () => {
    for (const status of [403, 404, 500]) {
      const fetch = vi.fn(async () => new Response("nope", { status }));
      await expect(make(fetch).lookup("42")).resolves.toBe("UNKNOWN");
    }
  });

  it("returns UNKNOWN on transport failure", async () => {
    const fetch = vi.fn(async () => { throw new Error("offline"); });
    await expect(make(fetch).lookup("42")).resolves.toBe("UNKNOWN");
  });
});

describe("graph adapter", () => {
  function make(fetch: typeof globalThis.fetch) {
    return createDirectory(
      { kind: "graph", tenantId: TENANT, clientId: CLIENT, clientSecret: "fixture" },
      fetch,
    );
  }

  function graphFetch(body: unknown, id = USER) {
    return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/oauth2/") || url.includes("token")) {
        expect(url).toContain(TENANT);
        expect(init?.method).toBe("POST");
        expect(String(init?.body)).toContain("grant_type=client_credentials");
        return Response.json({ access_token: "fixture-token", token_type: "Bearer", expires_in: 3600 });
      }
      return okGraph(body, id)(url, init);
    });
  }

  function monitored(allowedGroups: string, responses: Response[], linkOnly = false) {
    const issuer = `https://login.microsoftonline.com/${TENANT}/v2.0`;
    const cfg = loadConfig({DATABASE_URL:"unused",OIDC_ISSUER_URL:"https://primary.example.test",OIDC_CLIENT_ID:"portal",
      OIDC_EXTRA_PROVIDERS:JSON.stringify([{id:"office",issuer,clientId:CLIENT,allowedGroups,linkOnly}])});
    const profile = graphFetch({id:USER,accountEnabled:true});
    const transport = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url).endsWith("/checkMemberGroups")) return responses.shift() ?? new Response(null,{status:500});
      return profile(url,init);
    });
    const dirs = loadDirectories(cfg,{DIRECTORY_SECRET_TEST:"fixture",DIRECTORY_PROVIDERS:JSON.stringify([
      {providerId:"office",kind:"graph",clientId:CLIENT,secretRef:"DIRECTORY_SECRET_TEST"},
    ])},transport);
    return {client:dirs.clients.get(issuer)!,transport};
  }

  it("denies confirmed loss of Graph membership and checks only activity for linkOnly", async () => {
    const {client,transport} = monitored(CLIENT,[Response.json({value:[]})]);
    expect(await client.lookup(USER)).toBe("DISABLED");
    expect(transport).toHaveBeenLastCalledWith(`https://graph.microsoft.com/v1.0/users/${USER}/checkMemberGroups`,
      expect.objectContaining({method:"POST",redirect:"error",body:JSON.stringify({groupIds:[CLIENT]}),
        headers:expect.objectContaining({Authorization:"Bearer fixture-token"})}));
    const secondary = monitored(CLIENT,[],true);
    expect(await secondary.client.lookup(USER)).toBe("ACTIVE");
    expect(secondary.transport).toHaveBeenCalledTimes(2);
  });

  it("does not renew Graph access on incomplete, unrelated or failed membership responses", async () => {
    for (const response of [Response.json({}),Response.json({value:[USER]}),Response.json({value:[CLIENT,null]}),
      Response.json({value:[],"@odata.nextLink":"more"}),new Response(null,{status:403})]) {
      expect(await monitored(CLIENT,[response]).client.lookup(USER)).toBe("UNKNOWN");
    }
  });

  it("checks Graph groups in batches of at most 20 and accepts a match in the last batch", async () => {
    const ids = Array.from({length:21},(_,n) => `aaaaaaaa-aaaa-aaaa-aaaa-${String(n).padStart(12,"0")}`);
    const {client,transport} = monitored(ids.join(", "),[Response.json({value:[]}),Response.json({value:ids.slice(20)})]);
    expect(await client.lookup(USER)).toBe("ACTIVE");
    expect(transport.mock.calls.slice(2).map(([,init]) => JSON.parse(String(init?.body)).groupIds))
      .toEqual([ids.slice(0,20),ids.slice(20)]);
  });

  it("maps accountEnabled true/false to ACTIVE/DISABLED", async () => {
    await expect(make(graphFetch({ id: USER, accountEnabled: true })).lookup(USER))
      .resolves.toBe("ACTIVE");
    await expect(make(graphFetch({ id: USER, accountEnabled: false })).lookup(USER))
      .resolves.toBe("DISABLED");
  });

  it("requests redirect:error on the token and user fetches", async () => {
    const fetch = graphFetch({ id: USER, accountEnabled: true });
    await make(fetch).lookup(USER);
    expect(fetch.mock.calls.every(([, init]) => init && (init as RequestInit).redirect === "error")).toBe(true);
  });

  it("caches the token across lookups (expires_in 3600)", async () => {
    const fetch = graphFetch({ id: USER, accountEnabled: true });
    const dir = make(fetch);
    await dir.lookup(USER);
    await dir.lookup(USER);
    const tokenCalls = fetch.mock.calls.filter(([u]) => String(u).includes("/oauth2/"));
    expect(tokenCalls.length).toBe(1);
    expect(fetch.mock.calls.length).toBe(3); // 1 token + 2 user lookups
  });

  it("returns UNKNOWN for invalid uuid ids without calling fetch", async () => {
    const fetch = vi.fn(graphFetch({ id: USER, accountEnabled: true }));
    for (const bad of ["", "not-a-uuid", `${USER}x`]) {
      await expect(make(fetch).lookup(bad)).resolves.toBe("UNKNOWN");
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("returns UNKNOWN when response id mismatches the requested id", async () => {
    const other = "44444444-4444-4444-4444-444444444444";
    await expect(make(graphFetch({ id: other, accountEnabled: true }, USER)).lookup(USER))
      .resolves.toBe("UNKNOWN");
  });

  it("returns UNKNOWN when accountEnabled is not a boolean", async () => {
    await expect(make(graphFetch({ id: USER, accountEnabled: 1 })).lookup(USER))
      .resolves.toBe("UNKNOWN");
  });

  it("returns UNKNOWN for HTTP 403/404/500 on the user fetch", async () => {
    for (const status of [403, 404, 500]) {
      const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/oauth2/")) {
          return Response.json({ access_token: "fixture-token", token_type: "Bearer", expires_in: 3600 });
        }
        return new Response("nope", { status });
      });
      await expect(make(fetch).lookup(USER)).resolves.toBe("UNKNOWN");
    }
  });

  it("returns UNKNOWN on transport failure", async () => {
    const fetch = vi.fn(async () => { throw new Error("offline"); });
    await expect(make(fetch).lookup(USER)).resolves.toBe("UNKNOWN");
  });
});
it("reports membership only from a complete Authentik direct group list", async () => {
  const make = (body:unknown, allowedGroups?:string[]) => createDirectory({kind:"authentik",
    origin:"https://sso.example.test",token:"fixture",allowedGroups,roleGroups:["ops"]},async () => Response.json(body));
  const full = {pk:42,is_active:true,groups_obj:[{name:"staff",parent:null},{name:"extra",parents:[]}]};
  await expect(make(full,["staff"]).inspect!("42")).resolves.toEqual(
    {status:"ACTIVE",membership:{groups:["staff","extra"],watched:["staff","ops"]}});
  await expect(make(full,["staff"]).lookup("42")).resolves.toBe("ACTIVE");
  // linkOnly (no allowed groups), nested, missing and inactive answers carry no evidence.
  await expect(make(full).inspect!("42")).resolves.toEqual({status:"ACTIVE"});
  for (const nested of [{parent:"uuid"},{parents:["uuid"]}]) {
    await expect(make({...full,groups_obj:[{name:"staff",...nested}]},["staff"]).inspect!("42"))
      .resolves.toEqual({status:"ACTIVE"});
  }
  await expect(make({pk:42,is_active:true},["staff"]).inspect!("42")).resolves.toEqual({status:"UNKNOWN"});
  await expect(make({pk:42,is_active:false},["staff"]).inspect!("42")).resolves.toEqual({status:"DISABLED"});
});

it("honors Retry-After across lookups", async () => {
  const transport = vi.fn(async () => new Response(null,{status:429,headers:{"Retry-After":"20"}}));
  const client = createDirectory({kind:"authentik",origin:"https://sso.example.test",token:"fixture"},transport);
  expect(await client.lookup("42")).toBe("UNKNOWN");
  expect(await client.lookup("43")).toBe("UNKNOWN");
  expect(transport).toHaveBeenCalledOnce();
});
