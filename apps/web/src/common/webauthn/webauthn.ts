function toBase64Url(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function fromBase64Url(value: string): ArrayBuffer {
  const normalized = value.replaceAll("-", "+").replaceAll("_", "/");
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

export function isPasskeySupported(): boolean {
  return (
    typeof window !== "undefined" &&
    window.isSecureContext &&
    typeof PublicKeyCredential !== "undefined" &&
    typeof navigator !== "undefined" &&
    typeof navigator.credentials !== "undefined"
  );
}

export async function isConditionalUiSupported(): Promise<boolean> {
  if (!isPasskeySupported()) return false;
  try {
    return (await PublicKeyCredential.isConditionalMediationAvailable?.()) === true;
  } catch {
    return false;
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function decodeCredentialList(raw: unknown): PublicKeyCredentialDescriptor[] {
  if (!Array.isArray(raw)) return [];
  const out: PublicKeyCredentialDescriptor[] = [];
  for (const item of raw) {
    if (!isRecord(item) || typeof item.id !== "string") continue;
    const desc: PublicKeyCredentialDescriptor = { id: fromBase64Url(item.id), type: "public-key" };
    if (Array.isArray(item.transports)) {
      desc.transports = item.transports.filter((t): t is AuthenticatorTransport => typeof t === "string");
    }
    out.push(desc);
  }
  return out;
}

function toCreationOptions(raw: Record<string, unknown>): PublicKeyCredentialCreationOptions {
  const challenge = typeof raw.challenge === "string" ? fromBase64Url(raw.challenge) : new ArrayBuffer(0);
  const userObj = isRecord(raw.user) ? raw.user : {};
  const rpObj = isRecord(raw.rp) ? raw.rp : {};
  const pubKeyCredParams = Array.isArray(raw.pubKeyCredParams)
    ? raw.pubKeyCredParams
        .filter((p): p is { alg: number; type: "public-key" } => isRecord(p) && typeof p.alg === "number")
        .map((p): PublicKeyCredentialParameters => ({ alg: p.alg, type: "public-key" }))
    : [{ alg: -7, type: "public-key" as const }];
  return {
    challenge,
    rp: {
      name: typeof rpObj.name === "string" ? rpObj.name : "Qotion",
      ...(typeof rpObj.id === "string" ? { id: rpObj.id } : {}),
    },
    user: {
      id: typeof userObj.id === "string" ? fromBase64Url(userObj.id) : new ArrayBuffer(0),
      name: typeof userObj.name === "string" ? userObj.name : "",
      displayName: typeof userObj.displayName === "string" ? userObj.displayName : "",
    },
    pubKeyCredParams,
    excludeCredentials: decodeCredentialList(raw.excludeCredentials),
    ...(typeof raw.timeout === "number" ? { timeout: raw.timeout } : {}),
    ...(isRecord(raw.authenticatorSelection) ? { authenticatorSelection: raw.authenticatorSelection } : {}),
  };
}

function toRequestOptions(raw: Record<string, unknown>): PublicKeyCredentialRequestOptions {
  return {
    challenge: typeof raw.challenge === "string" ? fromBase64Url(raw.challenge) : new ArrayBuffer(0),
    ...(typeof raw.rpId === "string" ? { rpId: raw.rpId } : {}),
    ...(typeof raw.timeout === "number" ? { timeout: raw.timeout } : {}),
    allowCredentials: decodeCredentialList(raw.allowCredentials),
    userVerification:
      raw.userVerification === "required" || raw.userVerification === "discouraged" ? raw.userVerification : "preferred",
  };
}

export async function createPasskeyCredential(options: Record<string, unknown>): Promise<Record<string, unknown>> {
  const cred = await navigator.credentials.create({ publicKey: toCreationOptions(options) });
  if (!(cred instanceof PublicKeyCredential)) throw new Error("Passkey creation was cancelled.");
  const resp = cred.response;
  if (!(resp instanceof AuthenticatorAttestationResponse)) throw new Error("Unexpected attestation response.");
  const transports = typeof resp.getTransports === "function" ? resp.getTransports() : [];
  return {
    id: cred.id,
    rawId: toBase64Url(cred.rawId),
    type: cred.type,
    response: {
      clientDataJSON: toBase64Url(resp.clientDataJSON),
      attestationObject: toBase64Url(resp.attestationObject),
      transports,
    },
    clientExtensionResults: cred.getClientExtensionResults(),
  };
}

export async function getPasskeyCredential(
  options: Record<string, unknown>,
  opts?: { mediation?: CredentialMediationRequirement; signal?: AbortSignal },
): Promise<Record<string, unknown>> {
  const cred = await navigator.credentials.get({
    publicKey: toRequestOptions(options),
    ...(opts?.mediation ? { mediation: opts.mediation } : {}),
    ...(opts?.signal ? { signal: opts.signal } : {}),
  });
  if (!(cred instanceof PublicKeyCredential)) throw new Error("Passkey sign-in was cancelled.");
  const resp = cred.response;
  if (!(resp instanceof AuthenticatorAssertionResponse)) throw new Error("Unexpected assertion response.");
  return {
    id: cred.id,
    rawId: toBase64Url(cred.rawId),
    type: cred.type,
    response: {
      clientDataJSON: toBase64Url(resp.clientDataJSON),
      authenticatorData: toBase64Url(resp.authenticatorData),
      signature: toBase64Url(resp.signature),
      ...(resp.userHandle ? { userHandle: toBase64Url(resp.userHandle) } : {}),
    },
    clientExtensionResults: cred.getClientExtensionResults(),
  };
}
