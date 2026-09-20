#!/usr/bin/env python3
"""Semantic policy checks for ProCharting's Kubernetes source and releases."""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path
from typing import Any, Iterable

try:
    import yaml
except ModuleNotFoundError as error:  # pragma: no cover - exercised by operator environments
    raise SystemExit("PyYAML is required: python3 -m pip install PyYAML==6.0.2") from error


class UniqueKeyLoader(yaml.SafeLoader):
    """Safe YAML loader that refuses silently overwritten duplicate keys."""


def construct_unique_mapping(
    loader: UniqueKeyLoader, node: yaml.nodes.MappingNode, deep: bool = False
) -> dict[Any, Any]:
    mapping: dict[Any, Any] = {}
    for key_node, value_node in node.value:
        key = loader.construct_object(key_node, deep=deep)
        if key in mapping:
            raise yaml.constructor.ConstructorError(
                "while constructing a mapping",
                node.start_mark,
                f"found duplicate key {key!r}",
                key_node.start_mark,
            )
        mapping[key] = loader.construct_object(value_node, deep=deep)
    return mapping


UniqueKeyLoader.add_constructor(
    yaml.resolver.BaseResolver.DEFAULT_MAPPING_TAG, construct_unique_mapping
)

SENSITIVE_NAME = re.compile(
    r"(?:^|_)(?:PASSWORD|TOKEN|API_KEY|SECRET|SECRET_KEY|CLIENT_SECRET|PRIVATE_KEY|"
    r"SERVICE_ROLE_KEY|SESSION_SECRET|TRACKING_SALT|DATABASE_URL)(?:$|_)"
)
DIGEST_IMAGE = re.compile(r"^[^@\s]+@sha256:[0-9a-f]{64}$")
SHA_TAG_IMAGE = re.compile(r"^[^@\s]+:sha-[0-9a-f]{40}$")
SOURCE_DIGESTS = {
    f"sha256:{'0' * 63}{suffix}" for suffix in ("1", "2", "3", "4", "5")
}
GENERATED_CONFIG_MAPS = {
    "procharting-app-config",
    "procharting-market-data-config",
    "procharting-market-data-api-config",
    "procharting-market-data-worker-config",
    "procharting-scanner-config",
    "procharting-data-quality-config",
    "procharting-scanner-api-config",
    "procharting-scanner-worker-config",
}
PRUNED_KINDS = {
    "ConfigMap",
    "Service",
    "ServiceAccount",
    "Deployment",
    "HorizontalPodAutoscaler",
    "PodDisruptionBudget",
    "Ingress",
    "NetworkPolicy",
}
DATABASE_EGRESS_POLICIES = {"market-data-egress", "scanner-egress", "data-quality-egress"}
DATABASE_EGRESS_PORTS = {(5432, "TCP"), (6543, "TCP")}
PUBLIC_DATABASE_EXCEPTIONS = {
    "0.0.0.0/0": {
        "0.0.0.0/8",
        "10.0.0.0/8",
        "100.64.0.0/10",
        "127.0.0.0/8",
        "169.254.0.0/16",
        "172.16.0.0/12",
        "192.0.0.0/29",
        "192.0.0.170/31",
        "192.0.2.0/24",
        "192.88.99.0/24",
        "192.168.0.0/16",
        "198.18.0.0/15",
        "198.51.100.0/24",
        "203.0.113.0/24",
        "224.0.0.0/4",
        "240.0.0.0/4",
    },
    "::/0": {
        "::/96",
        "64:ff9b:1::/48",
        "100::/64",
        "2001:2::/48",
        "2001:10::/28",
        "2001:20::/28",
        "2001:db8::/32",
        "3fff::/20",
        "fc00::/7",
        "fe80::/10",
        "ff00::/8",
    },
}


def documents(path: Path) -> Iterable[dict[str, Any]]:
    try:
        loaded = yaml.load_all(path.read_text(encoding="utf-8"), Loader=UniqueKeyLoader)
        for document in loaded:
            if not isinstance(document, dict):
                continue
            if document.get("kind") == "List" and isinstance(document.get("items"), list):
                for item in document["items"]:
                    if isinstance(item, dict):
                        yield item
            else:
                yield document
    except (OSError, yaml.YAMLError) as error:
        raise ValueError(f"{path}: {error}") from error


def pod_spec(document: dict[str, Any]) -> dict[str, Any] | None:
    kind = document.get("kind")
    spec = document.get("spec", {})
    if kind in {"Deployment", "StatefulSet", "DaemonSet", "Job"}:
        return spec.get("template", {}).get("spec", {})
    if kind == "CronJob":
        return spec.get("jobTemplate", {}).get("spec", {}).get("template", {}).get("spec", {})
    return None


def object_name(document: dict[str, Any]) -> str:
    return str(document.get("metadata", {}).get("name", "<unnamed>"))


def database_ports_allowed(rule: dict[str, Any]) -> set[int]:
    """Return protected PostgreSQL ports a NetworkPolicy egress rule can reach."""
    ports = rule.get("ports")
    if not isinstance(ports, list) or not ports:
        return {port for port, _ in DATABASE_EGRESS_PORTS}

    allowed: set[int] = set()
    for entry in ports:
        if not isinstance(entry, dict) or str(entry.get("protocol", "TCP")).upper() != "TCP":
            continue
        start = entry.get("port")
        if start is None:
            return {port for port, _ in DATABASE_EGRESS_PORTS}
        if not isinstance(start, int):
            continue
        end = entry.get("endPort", start)
        if not isinstance(end, int):
            end = start
        allowed.update(
            protected
            for protected, _ in DATABASE_EGRESS_PORTS
            if start <= protected <= end
        )
    return allowed


def validate_public_database_egress(
    document: dict[str, Any], owner: str, errors: list[str]
) -> None:
    rules = document.get("spec", {}).get("egress", [])
    if not isinstance(rules, list):
        errors.append(f"{owner} must define egress rules")
        return

    database_rules = [
        rule
        for rule in rules
        if isinstance(rule, dict) and database_ports_allowed(rule)
    ]
    if len(database_rules) != 1:
        errors.append(
            f"{owner} must have exactly one egress rule capable of reaching PostgreSQL ports"
        )
        return

    rule = database_rules[0]
    ports = rule.get("ports", [])
    if not isinstance(ports, list):
        ports = []
    actual_ports = {
        (entry.get("port"), entry.get("protocol"))
        for entry in ports
        if isinstance(entry, dict)
    }
    if len(ports) != len(DATABASE_EGRESS_PORTS) or actual_ports != DATABASE_EGRESS_PORTS:
        errors.append(f"{owner} database egress must allow only TCP ports 5432 and 6543")

    peers = rule.get("to", [])
    if not isinstance(peers, list):
        peers = []
    if any(
        isinstance(peer, dict)
        and ("namespaceSelector" in peer or "podSelector" in peer)
        for peer in peers
    ):
        errors.append(f"{owner} base database egress must not use namespace or pod selectors")

    blocks: dict[str, dict[str, Any]] = {}
    malformed_peer = False
    for peer in peers:
        if not isinstance(peer, dict) or set(peer) != {"ipBlock"}:
            malformed_peer = True
            continue
        block = peer.get("ipBlock")
        if not isinstance(block, dict) or not isinstance(block.get("cidr"), str):
            malformed_peer = True
            continue
        cidr = block["cidr"]
        if cidr in blocks:
            malformed_peer = True
            continue
        blocks[cidr] = block

    if malformed_peer or len(peers) != len(PUBLIC_DATABASE_EXCEPTIONS):
        errors.append(f"{owner} database egress must use exactly two public ipBlock peers")
    if set(blocks) != set(PUBLIC_DATABASE_EXCEPTIONS):
        errors.append(f"{owner} database egress must target only 0.0.0.0/0 and ::/0")

    for cidr, expected in PUBLIC_DATABASE_EXCEPTIONS.items():
        block = blocks.get(cidr)
        if block is None:
            continue
        raw_exceptions = block.get("except", [])
        actual = (
            {value for value in raw_exceptions if isinstance(value, str)}
            if isinstance(raw_exceptions, list)
            else set()
        )
        missing = sorted(expected - actual)
        unexpected = sorted(actual - expected)
        if missing:
            errors.append(
                f"{owner} public database block {cidr} must exclude {', '.join(missing)}"
            )
        if unexpected:
            errors.append(
                f"{owner} public database block {cidr} has unexpected exclusions: "
                f"{', '.join(unexpected)}"
            )


def check_container(
    errors: list[str], owner: str, container: dict[str, Any], *, require_probes: bool
) -> None:
    name = str(container.get("name", "<unnamed>"))
    prefix = f"{owner} container {name}"
    resources = container.get("resources", {})
    for boundary in ("requests", "limits"):
        values = resources.get(boundary, {})
        for resource in ("cpu", "memory"):
            if not values.get(resource):
                errors.append(f"{prefix} is missing {boundary}.{resource}")

    security = container.get("securityContext", {})
    if security.get("allowPrivilegeEscalation") is not False:
        errors.append(f"{prefix} must set allowPrivilegeEscalation: false")
    if security.get("readOnlyRootFilesystem") is not True:
        errors.append(f"{prefix} must set readOnlyRootFilesystem: true")
    if security.get("privileged") is True:
        errors.append(f"{prefix} must not be privileged")
    dropped = security.get("capabilities", {}).get("drop", [])
    if "ALL" not in dropped:
        errors.append(f"{prefix} must drop ALL capabilities")

    if require_probes:
        for probe in ("startupProbe", "readinessProbe", "livenessProbe"):
            value = container.get(probe)
            if not isinstance(value, dict) or not any(
                mechanism in value for mechanism in ("httpGet", "tcpSocket", "exec", "grpc")
            ):
                errors.append(f"{prefix} is missing a valid {probe}")

    for env in container.get("env", []):
        if not isinstance(env, dict):
            continue
        env_name = str(env.get("name", ""))
        if SENSITIVE_NAME.search(env_name) and "value" in env:
            errors.append(f"{prefix} sets sensitive environment {env_name} as a literal")


def validate_http_probe_path(
    errors: list[str], owner: str, container: dict[str, Any], probe: str, expected: str
) -> None:
    actual = container.get(probe, {}).get("httpGet", {}).get("path")
    if actual != expected:
        errors.append(
            f"{owner} container {container.get('name', '<unnamed>')} "
            f"{probe} must use dependency-free HTTP {expected}"
        )


def validate_document(document: dict[str, Any], mode: str, errors: list[str]) -> None:
    kind = str(document.get("kind", "<unknown>"))
    name = object_name(document)
    owner = f"{kind}/{name}"

    if kind == "Secret":
        errors.append(f"{owner} must not be committed or rendered")
    if mode == "release" and kind == "Namespace":
        errors.append(f"{owner} is a bootstrap resource and must not be rendered in a release")
    if kind == "Namespace" and name == "procharting":
        labels = document.get("metadata", {}).get("labels", {}) or {}
        for policy in ("enforce", "audit", "warn"):
            if labels.get(f"pod-security.kubernetes.io/{policy}") != "restricted":
                errors.append(f"{owner} must set Pod Security {policy}=restricted")
            if labels.get(f"pod-security.kubernetes.io/{policy}-version") != "v1.29":
                errors.append(f"{owner} must pin Pod Security {policy}-version=v1.29")

    if mode == "release" and kind in PRUNED_KINDS:
        labels = document.get("metadata", {}).get("labels", {}) or {}
        if labels.get("app.kubernetes.io/part-of") != "procharting":
            errors.append(f"{owner} is missing the release inventory label")

    if kind == "ConfigMap":
        generated_base = next(
            (base for base in GENERATED_CONFIG_MAPS if name == base or name.startswith(f"{base}-")),
            None,
        )
        if generated_base and not re.fullmatch(rf"{re.escape(generated_base)}-[a-z0-9]{{10}}", name):
            errors.append(f"{owner} must retain its Kustomize content hash")
        for section in ("data", "binaryData"):
            for key in document.get(section, {}) or {}:
                if SENSITIVE_NAME.search(str(key)):
                    errors.append(f"{owner} contains sensitive-looking key {key}")
        if generated_base == "procharting-app-config" and document.get("data", {}).get(
            "PROCHARTS_ADMIN_CREDENTIALS_READ_ONLY"
        ) != "1":
            errors.append(
                f"{owner} must set PROCHARTS_ADMIN_CREDENTIALS_READ_ONLY=1 for replicated pods"
            )
        if generated_base == "procharting-app-config" and document.get("data", {}).get(
            "BACKTESTER_TRUSTED_CLIENT_IP_HEADER"
        ) != "x-real-ip":
            errors.append(
                f"{owner} must select ingress-nginx's sanitized x-real-ip client identity"
            )
        if generated_base == "procharting-scanner-worker-config":
            shutdown_timeout = 20_000
            for key in (
                "SCANNER_FUNDAMENTALS_TIMEOUT_MS",
                "SCANNER_SYMBOL_DIRECTORY_TIMEOUT_MS",
            ):
                try:
                    timeout = int(document.get("data", {}).get(key, ""))
                except (TypeError, ValueError):
                    timeout = 0
                if timeout <= 0 or timeout >= shutdown_timeout:
                    errors.append(
                        f"{owner} must set {key} below the {shutdown_timeout}ms shutdown deadline"
                    )

    if kind == "Service" and document.get("spec", {}).get("type", "ClusterIP") != "ClusterIP":
        errors.append(f"{owner} must remain ClusterIP")
    expected_apis = {
        "HorizontalPodAutoscaler": "autoscaling/v2",
        "PodDisruptionBudget": "policy/v1",
        "NetworkPolicy": "networking.k8s.io/v1",
        "Ingress": "networking.k8s.io/v1",
        "Deployment": "apps/v1",
    }
    if kind in expected_apis and document.get("apiVersion") != expected_apis[kind]:
        errors.append(f"{owner} must use {expected_apis[kind]}")
    if kind == "PodDisruptionBudget" and not document.get("spec", {}).get("selector", {}).get(
        "matchLabels"
    ):
        errors.append(f"{owner} must have a non-empty matchLabels selector")
    if kind == "NetworkPolicy" and name in DATABASE_EGRESS_POLICIES:
        validate_public_database_egress(document, owner, errors)
    if kind == "Deployment":
        strategy = document.get("spec", {}).get("strategy", {})
        if strategy.get("type") == "Recreate" and "rollingUpdate" in strategy:
            errors.append(f"{owner} mixes Recreate with rollingUpdate")
        if name == "redis":
            containers = document.get("spec", {}).get("template", {}).get("spec", {}).get(
                "containers", []
            )
            redis = next(
                (container for container in containers if container.get("name") == "redis"), {}
            )
            args = redis.get("args", [])
            try:
                policy = args[args.index("--maxmemory-policy") + 1]
            except (ValueError, IndexError):
                policy = None
            if policy != "noeviction":
                errors.append(
                    f"{owner} must use Redis noeviction so login lockout keys cannot be evicted"
                )

    spec = pod_spec(document)
    if spec is None:
        return
    if spec.get("automountServiceAccountToken") is not False:
        errors.append(f"{owner} must disable service-account token automount")
    if spec.get("nodeSelector", {}).get("kubernetes.io/os") != "linux":
        errors.append(f"{owner} must select kubernetes.io/os=linux")
    if spec.get("os", {}).get("name") != "linux":
        errors.append(f"{owner} must set pod os.name=linux")
    pod_security = spec.get("securityContext", {})
    if pod_security.get("runAsNonRoot") is not True:
        errors.append(f"{owner} must set pod runAsNonRoot: true")
    if pod_security.get("seccompProfile", {}).get("type") != "RuntimeDefault":
        errors.append(f"{owner} must set pod seccompProfile.type: RuntimeDefault")

    for container in spec.get("containers", []):
        check_container(errors, owner, container, require_probes=True)
        container_name = container.get("name")
        if name == "procharting-app" and container_name == "app":
            validate_http_probe_path(errors, owner, container, "startupProbe", "/api/health")
            validate_http_probe_path(errors, owner, container, "readinessProbe", "/api/health")
            validate_http_probe_path(errors, owner, container, "livenessProbe", "/api/health")
        if name in {"market-data", "market-data-worker", "scanner", "scanner-worker", "data-quality"}:
            if container_name in {"market-data", "scanner", "data-quality"}:
                validate_http_probe_path(errors, owner, container, "startupProbe", "/live")
                validate_http_probe_path(errors, owner, container, "readinessProbe", "/health")
                validate_http_probe_path(errors, owner, container, "livenessProbe", "/live")
        image = str(container.get("image", ""))
        validate_image(errors, owner, str(container.get("name", "<unnamed>")), image, mode)
    for container in spec.get("initContainers", []):
        native_sidecar = container.get("restartPolicy") == "Always"
        check_container(errors, owner, container, require_probes=native_sidecar)
        image = str(container.get("image", ""))
        validate_image(errors, owner, str(container.get("name", "<unnamed>")), image, mode)


def validate_image(errors: list[str], owner: str, container: str, image: str, mode: str) -> None:
    prefix = f"{owner} container {container}"
    if mode == "release":
        if not DIGEST_IMAGE.fullmatch(image):
            errors.append(f"{prefix} image must be pinned by sha256 digest in release mode")
            return
        digest = image.rsplit("@", 1)[1]
        if digest in SOURCE_DIGESTS:
            errors.append(f"{prefix} retains a source digest placeholder")
        return
    if not (DIGEST_IMAGE.fullmatch(image) or SHA_TAG_IMAGE.fullmatch(image)):
        errors.append(f"{prefix} image must use a sha tag or sha256 digest in source mode")


def validate_source_tree(source_tree: Path, errors: list[str]) -> None:
    for path in sorted(source_tree.rglob("*")):
        if path.suffix not in {".yaml", ".yml", ".json"} or not path.is_file():
            continue
        try:
            for document in documents(path):
                if document.get("kind") == "Secret":
                    errors.append(f"{path} commits a Secret resource")
                if document.get("kind") == "Kustomization" and document.get("secretGenerator"):
                    errors.append(f"{path} uses secretGenerator; Secrets must be provisioned externally")
        except ValueError as error:
            errors.append(str(error))


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--mode", choices=("source", "release"), required=True)
    parser.add_argument("--source-tree", type=Path)
    parser.add_argument("paths", nargs="+", type=Path)
    args = parser.parse_args()

    errors: list[str] = []
    count = 0
    if args.source_tree:
        validate_source_tree(args.source_tree, errors)

    for path in args.paths:
        try:
            for document in documents(path):
                count += 1
                validate_document(document, args.mode, errors)
                if args.mode == "release" and document.get("kind") == "Ingress":
                    hosts = [
                        rule.get("host", "")
                        for rule in document.get("spec", {}).get("rules", [])
                        if isinstance(rule, dict)
                    ]
                    if any(host in {"charts.example.com", ""} for host in hosts):
                        errors.append(f"Ingress/{object_name(document)} retains a source hostname")
                if args.mode == "release" and document.get("kind") == "ConfigMap":
                    target = document.get("data", {}).get(
                        "PROCHARTS_EXPECTED_SUPABASE_PROXY_TARGET", ""
                    )
                    if target == "https://supabase.example.com":
                        errors.append(
                            f"ConfigMap/{object_name(document)} retains the source Supabase target"
                        )
        except ValueError as error:
            errors.append(str(error))

    if errors:
        for error in errors:
            print(f"ERROR: {error}", file=sys.stderr)
        return 1
    print(f"Validated {count} Kubernetes objects in {args.mode} mode.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
