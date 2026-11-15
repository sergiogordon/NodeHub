# Console and errors

Not systematically captured. The observed request metadata included HTTP 200 responses for the paths listed in api-inventory.md. This does not establish that no other requests failed or that the console had no errors. A subsequent small response-header sample is recorded in api-inventory.md; it does not establish rate-limit or cache policy.

During the later browser pass, the captured console contained four warning entries of the same form: messaging realtime could not subscribe to the personal user channel because no session was found. Timing and whether they were transient during page loads were not established. The tool's warning buffer was not a complete page-by-page log. No 4xx/5xx responses appeared in the inspected event slices; this is not a comprehensive absence claim. Two websocket-created events were observed; polling interval and websocket use were not established.

Privacy audit: 28 saved screenshots were scanned with local text recognition for email addresses, long hexadecimal identifiers and JWT-like strings; no matches were found. This automated screen can miss text and does not prove every screenshot is free of sensitive content. The text/JSON output was separately searched for the requested credential-pattern terms with no matches on the latest pass.

Browser storage enumeration was attempted read-only, but the available diagnostic interface did not support its storage domains. Client-source references and this limitation are documented in api-inventory.md. No stored values were recorded.

During later candidate screening, two license detail views remained on their loading indicator during the observed waits, and no analytics response appeared in the inspected event slices. Returning to the list succeeded. No specific HTTP error or cause was established; the issue may be transient.

A subsequent read-only retry of `0x06…d829` again remained on the detail loading view during observation, without a captured analytics response or established HTTP error. The browser returned to the filtered list. The Cloudflare app connection requested reauthentication; a separately available project-local deployment-list command succeeded read-only.

A normal reload later restored candidate details and analytics responses. One request was reported blocked by the browser client in the inspected event slice; its endpoint and cause were not established. This does not prove the earlier loading cause.

After the live tests, 27 screenshots with test or bulk-create names were screened using local text recognition for email-address patterns, long hexadecimal IDs, and UUID-shaped strings; none were flagged. OCR can miss content and is not a guarantee. The two bulk result codes appeared in the computer-use accessibility output; the actual result screen was not saved to the research folder.
