export type OCRProfile = {
  provider: string;
  termsVersion: string;
  configurationId: string | null;
  project: string | null;
  approved: boolean;
  usedUnits: number;
  maxUnits: number;
  reservedMicros: number;
  maxMicros: number;
  unitMicros: number;
  googleAccepted?: boolean;
};
export function ocrConsentFields(profile?: OCRProfile | null) {
  return profile
    ? {
        ocrProvider: profile.provider,
        ocrTermsVersion: profile.termsVersion,
        ocrConfigurationId: profile.configurationId,
      }
    : {};
}
export function GoogleOCRConsent({ profile }: { profile: OCRProfile }) {
  return (
    <span>
      {profile.googleAccepted ? "Your account privacy acceptance covers Google Cloud Vision text extraction for private images and selected PDF pages." : "Google OCR requires current account privacy acceptance. Review Privacy choices to allow visual text extraction."}{" "}
      Native PDF text stays local. Approved cumulative limits: {profile.maxUnits} pages
      and ${(profile.maxMicros / 1000000).toFixed(2)}; uncertain attempts consume reservations.{" "}
      <a
        className="underline"
        href="https://cloud.google.com/vision/docs/data-usage"
        target="_blank"
        rel="noreferrer"
      >
        Google data handling
      </a>
      {" "}<button type="button" className="underline" onClick={() => window.dispatchEvent(new Event("nodehub-privacy-choices"))}>Privacy choices</button>
    </span>
  );
}
