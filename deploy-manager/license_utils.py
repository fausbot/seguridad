import base64
import json
import hashlib
import os
import subprocess
from Crypto.Cipher import AES
from Crypto.Util.Padding import pad, unpad

# Master Key used for encryption (must match .env in the web app)
DEFAULT_MASTER_KEY = "ZAPATO_ROJO_MASTER_KEY_2026"

def get_evp_key_iv(password, salt, key_len=32, iv_len=16):
    """
    Replicates OpenSSL's EVP_BytesToKey for CryptoJS compatibility.
    Derives key and IV from a password and salt using MD5.
    """
    password = password.encode('utf-8')
    d = d_i = b''
    while len(d) < key_len + iv_len:
        d_i = hashlib.md5(d_i + password + salt).digest()
        d += d_i
    return d[:key_len], d[key_len:key_len + iv_len]

def encrypt_license(payload, password=DEFAULT_MASTER_KEY):
    """
    Encrypts a dictionary into a CryptoJS-compatible AES string.
    """
    data = json.dumps(payload).encode('utf-8')
    salt = os.urandom(8)
    key, iv = get_evp_key_iv(password, salt)
    
    cipher = AES.new(key, AES.MODE_CBC, iv)
    # CryptoJS uses PKCS7 padding
    padded_data = pad(data, AES.block_size)
    encrypted = cipher.encrypt(padded_data)
    
    # Prepend Salted__ prefix + salt
    result = b'Salted__' + salt + encrypted
    return base64.b64encode(result).decode('utf-8')

def decrypt_license(token, password=DEFAULT_MASTER_KEY):
    """
    Decrypts a CryptoJS-compatible AES string back into a dictionary.
    """
    try:
        data = base64.b64decode(token)
        if data[:8] != b'Salted__':
            return None
        
        salt = data[8:16]
        encrypted = data[16:]
        
        key, iv = get_evp_key_iv(password, salt)
        cipher = AES.new(key, AES.MODE_CBC, iv)
        
        decrypted_padded = cipher.decrypt(encrypted)
        decrypted = unpad(decrypted_padded, AES.block_size)
        
        return json.loads(decrypted.decode('utf-8'))
    except Exception as e:
        print(f"Error decrypting license: {e}")
        return None

def get_google_access_token(project_id):
    """
    Attempts to retrieve a valid Google OAuth2 access token.
    First tries to read firebase-tools config and exchange the refresh token.
    Falls back to gcloud CLI.
    """
    import urllib.request
    import urllib.parse
    import time
    
    access_token = None
    refresh_token = None
    
    config_paths = [
        os.path.join(os.environ.get('USERPROFILE', ''), '.config', 'configstore', 'firebase-tools.json'),
        os.path.join(os.environ.get('APPDATA', ''), 'configstore', 'firebase-tools.json'),
        os.path.join(os.path.expanduser('~'), '.config', 'configstore', 'firebase-tools.json')
    ]
    
    for path in config_paths:
        if os.path.exists(path):
            try:
                with open(path, 'r', encoding='utf-8') as f:
                    data = json.load(f)
                    tokens = data.get('tokens', {})
                    access_token = tokens.get('access_token')
                    refresh_token = tokens.get('refresh_token')
                    expires_at = tokens.get('expires_at', 0)
                    
                    # If the access token is expired, discard it so we force a refresh
                    if access_token and expires_at:
                        if time.time() * 1000 > expires_at:
                            access_token = None
                            
                    if access_token or refresh_token:
                        break
            except Exception:
                continue

    # If the token is actually a refresh token
    if access_token and access_token.startswith("1//"):
        refresh_token = access_token
        access_token = None

    if refresh_token and not access_token:
        url = "https://oauth2.googleapis.com/token"
        client_id = os.environ.get("GOOGLE_OAUTH_CLIENT_ID", "").strip()
        env_secret = os.environ.get("GOOGLE_OAUTH_CLIENT_SECRET", "").strip()
        secrets_to_try = [env_secret] if env_secret else [None]
        if not client_id:
            secrets_to_try = []
        
        for secret in secrets_to_try:
            try:
                params = {
                    "client_id": client_id,
                    "refresh_token": refresh_token,
                    "grant_type": "refresh_token"
                }
                if secret:
                    params["client_secret"] = secret
                
                data = urllib.parse.urlencode(params).encode("utf-8")
                req = urllib.request.Request(url, data=data)
                with urllib.request.urlopen(req) as response:
                    res_data = json.loads(response.read().decode())
                    if "access_token" in res_data:
                        access_token = res_data["access_token"]
                        break
            except Exception as e:
                continue

    if not access_token:
        # Fallback to gcloud CLI
        try:
            gcloud_res = subprocess.run("gcloud auth print-access-token", shell=True, capture_output=True, text=True)
            if gcloud_res.returncode == 0:
                access_token = gcloud_res.stdout.strip()
        except Exception:
            pass

    return access_token

def install_license_to_firebase(project_id, token):
    """
    Uses Firebase CLI / Google REST API to set the license token in Firestore.
    """
    try:
        access_token = get_google_access_token(project_id)

        if not access_token:
            return False, "No se pudo obtener un access token de Firebase/Google. Intenta ejecutar 'gcloud auth print-access-token' o 'firebase login'."

        # 2. Prepare the Firestore REST API URL
        # We use a PATCH request to create/update the document
        url = f"https://firestore.googleapis.com/v1/projects/{project_id}/databases/(default)/documents/settings/license?updateMask.fieldPaths=token"
        
        # 3. Prepare the JSON payload in the required Google API format
        payload = {
            "fields": {
                "token": {"stringValue": token.strip()}
            }
        }
        
        # Use curl (built-in in Windows 10+) to send the request
        import json as j
        payload_str = j.dumps(payload).replace('"', '\\"')
        curl_cmd = f'curl -X PATCH -H "Authorization: Bearer {access_token}" -H "Content-Type: application/json" -d "{payload_str}" "{url}"'
        
        result = subprocess.run(curl_cmd, shell=True, capture_output=True, text=True, check=True)
        
        # Check if the result contains an error (REST API might return 200 with error inside or 400)
        if '"error"' in result.stdout.lower():
            return False, result.stdout
            
        return True, "Licencia sincronizada exitosamente con el servidor del cliente."
    except subprocess.CalledProcessError as e:
        detail = (e.stderr or "") + (e.stdout or "")
        return False, detail or f"Error de conexión (exit code {e.returncode})"
    except Exception as e:
        return False, str(e)
