#!/usr/bin/env python3
"""
Haalbaarheidstest voor de Pi: draai dit EERST op de Pi, voordat je de collector installeert.

  python3 smoketest.py            # TLS-tests naar de bronnen
  CHARGEE_HOST=192.168.x.y python3 smoketest.py   # test ook de Sparky

Meet per HTTPS-host: DNS, TCP-verbinding en TLS-handshake apart, plus de TLS-versie.
Go-grens uit het plan: handshake < 5 s. Alleen standaardbibliotheek.
"""
import os
import platform
import socket
import ssl
import sys
import time
import urllib.request

HOSTS = ["api.open-meteo.com", "api.energyzero.nl", "api-1.adax.no"]


def timed(fn):
    t0 = time.time()
    try:
        return fn(), (time.time() - t0) * 1000, None
    except Exception as err:  # noqa: BLE001 - doel is juist alles rapporteren
        return None, (time.time() - t0) * 1000, err


def test_tls(host):
    addr, ms_dns, err = timed(lambda: socket.getaddrinfo(host, 443, socket.AF_INET, socket.SOCK_STREAM)[0][4][0])
    if err:
        print("  %-22s DNS mislukt: %s" % (host, err))
        return False
    sock, ms_tcp, err = timed(lambda: socket.create_connection((addr, 443), timeout=15))
    if err:
        print("  %-22s TCP mislukt: %s" % (host, err))
        return False
    ctx = ssl.create_default_context()
    tls, ms_tls, err = timed(lambda: ctx.wrap_socket(sock, server_hostname=host))
    if err:
        sock.close()
        print("  %-22s TLS mislukt na %.0f ms: %s" % (host, ms_tls, err))
        return False
    version = tls.version()
    tls.close()
    flag = "ok" if ms_tls < 5000 else "TE TRAAG (>5 s)"
    print("  %-22s dns %4.0f ms, tcp %4.0f ms, tls %5.0f ms (%s)  %s" % (host, ms_dns, ms_tcp, ms_tls, version, flag))
    return ms_tls < 5000


def test_sparky(host):
    ok = True
    for path in ("/api/v1/data", "/api/v1/telegram"):
        body, ms, err = timed(lambda p=path: urllib.request.urlopen("http://%s%s" % (host, p), timeout=4).read())
        if err:
            print("  %-18s mislukt na %.0f ms: %s" % (path, ms, err))
            ok = False
        else:
            print("  %-18s ok, %d bytes in %.0f ms" % (path, len(body), ms))
    return ok


def main():
    print("Python   : %s" % sys.version.split()[0])
    print("Platform : %s" % platform.platform())
    print("Machine  : %s" % platform.machine())
    print("OpenSSL  : %s" % ssl.OPENSSL_VERSION)
    if os.path.exists("/proc/cpuinfo"):
        for line in open("/proc/cpuinfo"):
            if line.startswith(("model name", "Model")):
                print("CPU      : %s" % line.split(":", 1)[1].strip())
                break
    print("\nHTTPS-bronnen (3 pogingen, de eerste is de koude):")
    ok = True
    for host in HOSTS:
        for _ in range(3):
            ok = test_tls(host) and ok
    sparky = os.environ.get("CHARGEE_HOST", "").strip()
    if sparky:
        print("\nSparky op %s:" % sparky)
        ok = test_sparky(sparky) and ok
    else:
        print("\nCHARGEE_HOST niet gezet: Sparky-test overgeslagen")
    print("\nUitkomst: %s" % ("alles ok" if ok else "er ging iets mis, zie hierboven"))
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
