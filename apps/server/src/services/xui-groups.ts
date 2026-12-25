export const allPanelGroup = { provider: "*", group: "All" } as const;

type PolicyGroups = {
  provider: string;
  group: string;
  accessGroups?: { provider: string; group: string }[];
};

export function policyGroups(policy: PolicyGroups) {
  return policy.accessGroups ?? [{ provider: policy.provider, group: policy.group }];
}

export function policyAllows(
  policy: PolicyGroups,
  allowed: (provider: string, group: string) => boolean,
  allUsers = false,
) {
  return policyGroups(policy).some(({ provider, group }) =>
    provider === allPanelGroup.provider && group === allPanelGroup.group
      ? allUsers
      : allowed(provider, group));
}
