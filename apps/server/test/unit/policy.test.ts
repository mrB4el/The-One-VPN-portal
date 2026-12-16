import { describe, it, expect } from "vitest";
import { evaluateAccess, resolveRole } from "../../src/services/policy.js";

describe("evaluateAccess — fail-closed VPN admission (§25)", () => {
  const allowed = ["vpn-users"];

  it("allows membership in an allowed group", () => {
    const d = evaluateAccess({
      claims: { groups: ["devs", "vpn-users"], active: true },
      adminBlocked: false,
      allowedGroups: allowed,
    });
    expect(d.allowed).toBe(true);
    expect(d.matchedGroup).toBe("vpn-users");
    expect(d.reason).toBeNull();
  });

  it("denies when the user has no allowed group", () => {
    const d = evaluateAccess({
      claims: { groups: ["devs"], active: true },
      adminBlocked: false,
      allowedGroups: allowed,
    });
    expect(d.allowed).toBe(false);
    expect(d.reason).toBe("NO_VPN_GROUP");
    expect(d.matchedGroup).toBeNull();
  });

  it("fails closed when the policy allows no groups at all", () => {
    const d = evaluateAccess({
      claims: { groups: ["vpn-users", "anything"], active: true },
      adminBlocked: false,
      allowedGroups: [],
    });
    expect(d.allowed).toBe(false);
    expect(d.reason).toBe("NO_VPN_GROUP");
  });

  it("denies an inactive identity even with an allowed group", () => {
    const d = evaluateAccess({
      claims: { groups: ["vpn-users"], active: false },
      adminBlocked: false,
      allowedGroups: allowed,
    });
    expect(d.allowed).toBe(false);
    expect(d.reason).toBe("IDENTITY_INACTIVE");
  });

  it("denies a locally admin-blocked user", () => {
    const d = evaluateAccess({
      claims: { groups: ["vpn-users"], active: true },
      adminBlocked: true,
      allowedGroups: allowed,
    });
    expect(d.allowed).toBe(false);
    expect(d.reason).toBe("LOCALLY_BLOCKED");
  });

  it("inactive identity is reported before a local admin block", () => {
    const d = evaluateAccess({
      claims: { groups: ["vpn-users"], active: false },
      adminBlocked: true,
      allowedGroups: allowed,
    });
    expect(d.allowed).toBe(false);
    expect(d.reason).toBe("IDENTITY_INACTIVE");
  });

  it("denies when claims carry no groups at all (missing claim => fail closed)", () => {
    const d = evaluateAccess({
      claims: { groups: [], active: true },
      adminBlocked: false,
      allowedGroups: allowed,
    });
    expect(d.allowed).toBe(false);
    expect(d.reason).toBe("NO_VPN_GROUP");
  });
});

describe("resolveRole — group-to-role mapping (§5)", () => {
  const roleMap: Record<string, "USER" | "OPERATOR" | "ADMIN"> = {
    users: "USER",
    ops: "OPERATOR",
    admins: "ADMIN",
  };

  it("maps mapped groups, highest role wins regardless of order", () => {
    expect(resolveRole(["users", "admins"], roleMap)).toBe("ADMIN");
    expect(resolveRole(["admins", "users"], roleMap)).toBe("ADMIN");
    expect(resolveRole(["users", "ops"], roleMap)).toBe("OPERATOR");
    expect(resolveRole(["ops", "users"], roleMap)).toBe("OPERATOR");
  });

  it("defaults to USER when nothing maps", () => {
    expect(resolveRole([], roleMap)).toBe("USER");
    expect(resolveRole(["unknown-group"], roleMap)).toBe("USER");
  });

  it("ignores unmapped groups", () => {
    expect(resolveRole(["random"], roleMap)).toBe("USER");
  });
});
