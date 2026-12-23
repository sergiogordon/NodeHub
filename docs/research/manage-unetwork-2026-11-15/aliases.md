# Aliases

The selected license's Settings tab displayed an Edit control and No Alias. Its editor displayed 0/24 characters and Save. The editor was closed without saving. Historical repository research reports trimming and a 24 JavaScript-unit limit, and identifies POST `licenses_update_license_alias` with `{ alias, licenseId }`; these details were not independently rechecked against the current bundle. Searchability, allowed characters and uniqueness remain open.

On 15 November the editor was filled with a 32-character synthetic value; it displayed the first 24 and `24/24`, then was closed without saving. Screenshot `14-alias-validation.jpg`. Current bundle slices to 24 JavaScript string units on input and trims on submit. It sends `licenses_update_license_alias` with `alias` and `licenseId`. This does not establish provider-side uniqueness or allowed-character rules.
