import socket
import ssl
import sys
import threading
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1]))
from certificates import make  # noqa: E402


def test_a_phone_that_trusts_the_authority_can_connect(tmp_path):
    cert, key, ca = make(tmp_path, ["192.168.1.5"])
    server = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    server.load_cert_chain(cert, key)
    listener = socket.create_server(("127.0.0.1", 0))

    def answer():
        for _ in range(2):
            try:
                with server.wrap_socket(listener.accept()[0], server_side=True) as s:
                    s.sendall(b"hello")
            except (ssl.SSLError, OSError):
                pass

    threading.Thread(target=answer, daemon=True).start()
    try:
        with socket.create_connection(listener.getsockname()) as raw, ssl.create_default_context().wrap_socket(raw, server_hostname="127.0.0.1"):
            raise AssertionError("trusted without the authority")
    except ssl.SSLCertVerificationError:
        pass
    with socket.create_connection(listener.getsockname()) as raw, ssl.create_default_context(cafile=str(ca)).wrap_socket(raw, server_hostname="127.0.0.1") as s:
        assert s.recv(5) == b"hello"
    listener.close()


def test_a_new_address_gets_a_new_certificate_from_the_same_authority(tmp_path):
    cert, _, ca = make(tmp_path, ["192.168.1.5"])
    first, authority = cert.read_bytes(), ca.read_bytes()
    make(tmp_path, ["192.168.1.5"])
    assert cert.read_bytes() == first
    make(tmp_path, ["192.168.1.9"])
    assert cert.read_bytes() != first and ca.read_bytes() == authority
