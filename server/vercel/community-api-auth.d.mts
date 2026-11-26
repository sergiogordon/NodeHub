export function communityJson(data: unknown, status?: number, extraHeaders?: Record<string, string>): Response;
export function communityErrorResponse(error: unknown): Response;

export function requireCommunityOperator(
  request: Request,
  options?: { processEnv?: NodeJS.ProcessEnv; now?: () => number },
): Promise<{
  response?: Response;
  tenantId?: string;
  db?: any;
  session?: any;
}>;

export function requireGrokBotAutomation(
  request: Request,
  options?: { processEnv?: NodeJS.ProcessEnv; now?: () => number },
): Promise<{
  response?: Response;
  tenantId?: string;
  db?: any;
  rawBody?: string;
  body?: any;
  proof?: { signatureHash: string; expiresAt: number };
}>;
