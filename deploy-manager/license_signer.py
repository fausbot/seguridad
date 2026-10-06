"""
license_signer.py — Firma digital de licencias formato CF2 (Ed25519).

Formato del token:
    CF2.<payload_base64url>.<firma_base64url>

- La firma se calcula sobre los bytes ASCII de "<payload_base64url>".
- La LLAVE PRIVADA vive fuera del repositorio:
      %USERPROFILE%\\.controlface\\license_ed25519_private.pem
  (o en la ruta indicada por la variable de entorno CF_LICENSE_PRIVATE_KEY).
- La LLAVE PÚBLICA (hex) se incrusta en la app web y en Cloud Functions.
  Solo sirve para verificar; no permite fabricar licencias.

¡NUNCA subir el archivo .pem a Git ni compartirlo!
"""
import base64
import json
import os

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import (
    Ed25519PrivateKey,
    Ed25519PublicKey,
)

TOKEN_PREFIX = "CF2."

DEFAULT_KEY_DIR = os.path.join(os.path.expanduser("~"), ".controlface")
DEFAULT_KEY_PATH = os.path.join(DEFAULT_KEY_DIR, "license_ed25519_private.pem")


def _key_path():
    return os.environ.get("CF_LICENSE_PRIVATE_KEY", DEFAULT_KEY_PATH)


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def _b64url_decode(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def private_key_exists() -> bool:
    return os.path.isfile(_key_path())


def generate_keypair(overwrite: bool = False) -> str:
    """Genera el par de llaves una única vez. Retorna la llave pública en hex."""
    path = _key_path()
    if os.path.exists(path) and not overwrite:
        raise FileExistsError(
            f"Ya existe una llave privada en {path}. "
            "Regenerarla invalidaría TODAS las licencias CF2 emitidas."
        )
    os.makedirs(os.path.dirname(path), exist_ok=True)
    priv = Ed25519PrivateKey.generate()
    pem = priv.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    )
    with open(path, "wb") as f:
        f.write(pem)
    return get_public_key_hex()


def _load_private_key() -> Ed25519PrivateKey:
    path = _key_path()
    if not os.path.isfile(path):
        raise FileNotFoundError(
            f"No se encontró la llave privada de licencias en {path}."
        )
    with open(path, "rb") as f:
        return serialization.load_pem_private_key(f.read(), password=None)


def get_public_key_hex() -> str:
    pub = _load_private_key().public_key()
    raw = pub.public_bytes(
        encoding=serialization.Encoding.Raw,
        format=serialization.PublicFormat.Raw,
    )
    return raw.hex()


def sign_license(payload: dict) -> str:
    """Firma el payload y retorna el token CF2."""
    body = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    body_b64 = _b64url_encode(body)
    signature = _load_private_key().sign(body_b64.encode("ascii"))
    return f"{TOKEN_PREFIX}{body_b64}.{_b64url_encode(signature)}"


def verify_license(token: str, public_key_hex: str = None):
    """Verifica un token CF2. Retorna el payload (dict) o None si es inválido."""
    try:
        if not token or not token.startswith(TOKEN_PREFIX):
            return None
        body_b64, sig_b64 = token[len(TOKEN_PREFIX):].split(".")
        pub_hex = public_key_hex or get_public_key_hex()
        pub = Ed25519PublicKey.from_public_bytes(bytes.fromhex(pub_hex))
        pub.verify(_b64url_decode(sig_b64), body_b64.encode("ascii"))
        return json.loads(_b64url_decode(body_b64).decode("utf-8"))
    except Exception:
        return None


if __name__ == "__main__":
    # Uso: python license_signer.py  → genera el par (solo la primera vez) y muestra la pública.
    if private_key_exists():
        print("Llave privada existente en:", _key_path())
    else:
        generate_keypair()
        print("[OK] Llave privada creada en:", _key_path())
    print("LLAVE PÚBLICA (hex):", get_public_key_hex())
