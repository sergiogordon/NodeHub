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
      {profile.googleAccepted ? "Your current terms and privacy acceptance covers the disclosed Google Cloud Vision processing for requested private-image and selected-page extraction." : "Review current Terms and privacy before requesting visual extraction. An earlier Google OCR decline or withdrawal remains in effect until explicitly restored."}{" "}
      Native PDF text is extracted within NodeHub without Google. Approved cumulative limits: {profile.maxUnits} pages
      and ${(profile.maxMicros / 1000000).toFixed(2)}; uncertain attempts consume reservations.{" "}
      <a
        className="underline"
        href="https://cloud.google.com/vision/docs/data-usage"
        target="_blank"
        rel="noreferrer"
      >
        Google data handling
      </a>
      {" "}<button type="button" className="underline" onClick={() => window.dispatchEvent(new Event("nodehub-privacy-choices"))}>Terms and privacy</button>
    </span>
  );
}
