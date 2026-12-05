// ABL AI Core (the employee platform): where staff sign in with Lark and
// whose 员工与权限 decides who may use this site. Its address is the
// ABL_PLATFORM_URL env var, inlined at build by next.config.ts so pages can
// link back to it too (a change needs a redeploy, like every env var here).
export const PLATFORM_URL = (process.env.ABL_PLATFORM_URL || "https://ai.americanbestlife.com").replace(/\/+$/, "");

// The platform's own account page (spec: abl-ai-core docs/workbench-ia-rebrand-spec.md §6)
export const PLATFORM_ACCOUNT_URL = `${PLATFORM_URL}/account`;
