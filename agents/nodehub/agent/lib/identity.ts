import { extractBearerToken, verifyOidc, type AuthFn } from "eve/channels/auth";

const ACCOUNT = /^acct_[A-Za-z0-9_-]{32,64}$/;

/**
 * Only NodeHub's production deployment may open or continue a conversation,
 * and only it may say for which owner. The headers are ignored for any other
 * caller, including this project's own deployments.
 */
export const nodehubGateway: AuthFn<Request> = async (request) => {
  const accountId = request.headers.get("x-nodehub-agent-account") ?? "";
  const subjectId = request.headers.get("x-nodehub-agent-subject") ?? "";
  if (!ACCOUNT.test(accountId) || subjectId.length === 0 || subjectId.length > 200) return null;
  const bearer = extractBearerToken(request.headers.get("authorization"));
  if (!bearer || !(await trusted(bearer))) return null;
  return {
    authenticator: "nodehub-gateway",
    issuer: "nodehub",
    principalType: "user",
    principalId: accountId,
    subject: subjectId,
    attributes: { subjectId },
  };
};

async function trusted(bearer: string): Promise<boolean> {
  // Local fixture runs: no Vercel identity exists. Never true on a deployment.
  const dev = process.env.NODEHUB_AGENT_DEV_TOKEN;
  if (process.env.EVE_DEV === "1" && !process.env.VERCEL && dev && dev.length >= 32) return bearer === dev;
  const team = process.env.NODEHUB_OIDC_TEAM, projectId = process.env.NODEHUB_PROJECT_ID, project = process.env.NODEHUB_PROJECT_NAME;
  if (!team || !projectId || !project) return false;
  // verifyOidc, not verifyVercelOidc: the latter also accepts this project's own tokens.
  const result = await verifyOidc(bearer, {
    issuer: `https://oidc.vercel.com/${team}`,
    audiences: [`https://vercel.com/${team}`],
    subjects: [`owner:${team}:project:${project}:environment:production`],
    claims: { project_id: [projectId], environment: ["production"] },
  });
  return result.ok;
}
