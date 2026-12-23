import crypto from "crypto";

export function isEvalHooksEnabled(): boolean {
  return process.env.ENABLE_EVAL_HOOKS === "true";
}

function deriveKey(): Buffer {
  const secret = process.env.APP_SECRET || "dev-only-insecure-secret-change-me";
  return crypto.createHash("sha256").update(secret).digest();
}

export function encryptSecret(plain: string): string {
  const key = deriveKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("base64")}.${tag.toString("base64")}.${encrypted.toString("base64")}`;
}

export function decryptSecret(cipherText: string | null | undefined): string | null {
  if (!cipherText) return null;
  try {
    const [ivB64, tagB64, dataB64] = cipherText.split(".");
    if (!ivB64 || !tagB64 || !dataB64) return null;
    const key = deriveKey();
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(ivB64, "base64"));
    decipher.setAuthTag(Buffer.from(tagB64, "base64"));
    const plain = Buffer.concat([
      decipher.update(Buffer.from(dataB64, "base64")),
      decipher.final(),
    ]);
    return plain.toString("utf8");
  } catch {
    return null;
  }
}
