"""Immutable upstream builds validated by the isolated Docker stands."""
import argparse

DIGESTS = {
    '3.12.0': '5c7afa4188dcc2220b3f8a19993b0a8c8f9ff1804803259d3dad2595bc7c9ed5',
    '3.13.0': 'd67f2c5eaf7e7fb137541cb747ff4879393558dc48c8d8746d085ea151c052b2',
}


def panel_fixture(description, default):
    parser = argparse.ArgumentParser(description=description)
    parser.add_argument('--version', choices=tuple(DIGESTS), default=default)
    version = parser.parse_args().version
    return version, 'ghcr.io/mhsanaei/3x-ui@sha256:' + DIGESTS[version]
