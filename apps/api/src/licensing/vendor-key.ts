/**
 * The vendor's Ed25519 license-signing PUBLIC key (base64 DER SPKI or PEM), compiled into every
 * release. Empty until the owner generates the vendor key pair with `scripts/license/keygen.mjs`
 * (docs/LICENSING.md); with it empty, production installations stay read-only (`no_vendor_key`).
 * The matching private key must never be committed or shipped.
 */
export const VENDOR_LICENSE_PUBLIC_KEY = '';
