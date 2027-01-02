"""
https on the shop's own Wi-Fi, without a domain name. Phones allow the camera and offline use only
over https, so this makes a small certificate authority on this computer. Each phone trusts it once.
The same approach as ask-my-docs.
"""

from __future__ import annotations

import contextlib
import datetime
import ipaddress
import socket
from pathlib import Path

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID


def lan_addresses() -> list[str]:
    """This computer's private IPv4 addresses. Nothing is sent to find them."""
    found = []
    with contextlib.suppress(OSError), socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        s.connect(("192.0.2.1", 9))  # a documentation address: this only picks a route
        found.append(s.getsockname()[0])
    with contextlib.suppress(OSError):
        found += [i[4][0] for i in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET)]
    good = [a for a in dict.fromkeys(found) if (ip := ipaddress.ip_address(a)).is_private and not (ip.is_loopback or ip.is_link_local)]
    return good or ["127.0.0.1"]


def _save_key(key, path: Path):
    path.write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
    with contextlib.suppress(OSError):
        path.chmod(0o600)


def make(folder: Path, hosts: list[str]) -> tuple[Path, Path, Path]:
    """(certificate, key, authority). The authority lasts 10 years; the certificate is remade when an address changes or it nears its end."""
    folder.mkdir(parents=True, exist_ok=True)
    ca_path, ca_key_path, path, key_path = (folder / n for n in ("ca.crt", "ca.key", "server.crt", "server.key"))
    now, day = datetime.datetime.now(datetime.UTC), datetime.timedelta(days=1)
    if not (ca_path.is_file() and ca_key_path.is_file()):
        ca_key = ec.generate_private_key(ec.SECP256R1())
        name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, f"Godown on {socket.gethostname()}")])
        ca = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(ca_key.public_key()).serial_number(x509.random_serial_number())
              .not_valid_before(now - day).not_valid_after(now + 3650 * day)
              .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
              .add_extension(x509.KeyUsage(digital_signature=True, key_cert_sign=True, crl_sign=True, content_commitment=False, key_encipherment=False,
                                           data_encipherment=False, key_agreement=False, encipher_only=False, decipher_only=False), critical=True)
              .sign(ca_key, hashes.SHA256()))
        _save_key(ca_key, ca_key_path)
        ca_path.write_bytes(ca.public_bytes(serialization.Encoding.PEM))
        path.unlink(missing_ok=True)
    ca = x509.load_pem_x509_certificate(ca_path.read_bytes())
    ca_key = serialization.load_pem_private_key(ca_key_path.read_bytes(), password=None)
    wanted = sorted({*hosts, "127.0.0.1"})
    if path.is_file() and key_path.is_file():
        old = x509.load_pem_x509_certificate(path.read_bytes())
        names = old.extensions.get_extension_for_class(x509.SubjectAlternativeName).value.get_values_for_type(x509.IPAddress)
        if sorted(map(str, names)) == wanted and old.not_valid_after_utc - now > 30 * day:
            return path, key_path, ca_path
    key = ec.generate_private_key(ec.SECP256R1())
    cert = (x509.CertificateBuilder().subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Godown")])).issuer_name(ca.subject)
            .public_key(key.public_key()).serial_number(x509.random_serial_number()).not_valid_before(now - day).not_valid_after(now + 397 * day)
            .add_extension(x509.SubjectAlternativeName([x509.DNSName("localhost"), *(x509.IPAddress(ipaddress.ip_address(h)) for h in wanted)]), critical=False)
            .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
            .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
            .sign(ca_key, hashes.SHA256()))
    _save_key(key, key_path)
    path.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    return path, key_path, ca_path
