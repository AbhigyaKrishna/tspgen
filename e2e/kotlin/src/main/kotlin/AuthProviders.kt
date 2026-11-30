package com.example.petstore

/** Ktor authentication provider for the PartnerKey scheme, mapped in tspconfig through `auth-providers`. */
const val PARTNER_PROVIDER = "partner-key"

/**
 * Ktor authentication provider for the custom SignatureAuth scheme (http "Signature", which no generator checks
 * itself), mapped in secure-resources.yaml through `auth-providers`; other configs use the scheme id.
 */
const val SIGNATURE_PROVIDER = "signature"
