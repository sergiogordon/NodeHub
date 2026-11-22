import { Check, LoaderCircle } from "lucide-react";
import { Button } from "./ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import type { LicensePassConfigData } from "../lib/license-pass-api";

const DEFAULT_VISITOR_TERMS = "Each successful request issues one lease code. Keep it private and redeem it in the official Unetwork app.";

export function hasWalletDispenserPass(config: LicensePassConfigData | null) {
  return Boolean(config?.passes?.some(pass => pass.scalableMode === true));
}

export function DispenserOnboardingStepCreate({ signedIn, working, mutationBlocked, walletModeEnabled, onCreate }: {
  signedIn: boolean;
  working: boolean;
  mutationBlocked: boolean;
  walletModeEnabled: boolean;
  onCreate: () => void;
}) {
  return <Card className="license-pass-panel"><CardHeader><CardTitle>Create my dispenser</CardTitle></CardHeader><CardContent className="space-y-3">
    <p className="panel-note">One paused wallet-inventory pass with your signed-in wallet defaults, a 1,000 license ceiling, and an integration token minted immediately. No site origins are required to start.</p>
    {!signedIn ? <p className="license-pass-note" role="status">Sign in with your operator wallet to create a dispenser.</p> : null}
    {walletModeEnabled === false ? <p className="license-pass-note" role="status">Wallet inventory dispensers are not enabled on this deployment.</p> : null}
    <Button onClick={onCreate} disabled={!signedIn || walletModeEnabled !== true || mutationBlocked || working}>
      {working ? <LoaderCircle size={16} className="animate-spin" aria-hidden="true" /> : <Check size={16} aria-hidden="true" />}
      Create my dispenser
    </Button>
  </CardContent></Card>;
}

export { DEFAULT_VISITOR_TERMS };
