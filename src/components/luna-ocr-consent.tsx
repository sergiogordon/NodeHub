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
      I authorize this private image or selected PDF pages to be sent to Google
      Cloud Vision project {profile.project ?? "pending approval"} for text
      detection. Google says online images are processed in memory without disk
      persistence, with temporary request metadata logs and no model training. I
      accept the separately approved cumulative limits: {profile.maxUnits} pages
      and ${(profile.maxMicros / 1000000).toFixed(2)}. Reservations count each
      submitted page at $0.0015 even if free credits apply; uncertain attempts
      consume reservations. This does not authorize OpenAI processing.{" "}
      <a
        className="underline"
        href="https://cloud.google.com/vision/docs/data-usage"
        target="_blank"
        rel="noreferrer"
      >
        Google data terms
      </a>
    </span>
  );
}
