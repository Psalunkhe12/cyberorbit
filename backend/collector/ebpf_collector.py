import hashlib
import json
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

from backend.normalizer.ocsf import (
    to_ocsf_detection_finding,
    to_ocsf_network_activity,
    to_ocsf_process_activity,
)

SUSPICIOUS_BINARIES = ("/tmp/", "/dev/shm/", "ncat", "/bin/nc", "python -c", "bash -i")


class EbpfTetragonCollector:
    """
    Ingests Cilium Tetragon eBPF JSON telemetry (process_exec, process_kprobe)
    and normalizes it into OCSF-enriched CyberOrbit network_events and alerts.
    """

    def __init__(self, log_path: Optional[Path] = None):
        self.log_path = Path(log_path) if log_path else Path("/var/log/tetragon/tetragon.log")

    @staticmethod
    def _normalize_ts(ts_raw: Any) -> str:
        if isinstance(ts_raw, str) and ts_raw.strip():
            s = ts_raw.strip()
            if s.endswith("Z"):
                return s
            try:
                dt = datetime.fromisoformat(s)
                if dt.tzinfo is None:
                    dt = dt.replace(tzinfo=timezone.utc)
                return dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
            except ValueError:
                pass
        return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")

    @staticmethod
    def _deterministic_id(seed: str) -> str:
        digest = hashlib.sha256(seed.encode("utf-8")).hexdigest()
        return str(uuid.UUID(digest[:32]))

    def normalize_tetragon_event(self, raw: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        if not isinstance(raw, dict):
            return None

        node_name = str(raw.get("node_name") or "linux-host")
        ts = self._normalize_ts(raw.get("time"))

        # 1. Kernel Process Execution (process_exec)
        if "process_exec" in raw and isinstance(raw["process_exec"], dict):
            pe = raw["process_exec"]
            proc = pe.get("process") if isinstance(pe.get("process"), dict) else {}
            parent = pe.get("parent") if isinstance(pe.get("parent"), dict) else {}

            binary = str(proc.get("binary") or "unknown")
            arguments = str(proc.get("arguments") or "")
            pid = int(proc.get("pid") or 0)
            uid = proc.get("uid")
            parent_bin = str(parent.get("binary") or "unknown")

            ocsf = to_ocsf_process_activity(
                timestamp=ts,
                binary=binary,
                arguments=arguments,
                pid=pid,
                parent_binary=parent_bin,
                uid=uid,
                node_name=node_name,
            )

            cmd_full = f"{binary} {arguments}".strip()
            is_suspicious = any(pattern in cmd_full.lower() for pattern in SUSPICIOUS_BINARIES)
            event_id = self._deterministic_id(f"ebpf_exec_{ts}_{node_name}_{pid}_{binary}")

            if is_suspicious:
                alert_data = {
                    "id": event_id,
                    "severity": "HIGH",
                    "event": f"eBPF Suspicious Process Execution: {binary}",
                    "ip": "127.0.0.1",
                    "dest_ip": None,
                    "asset": node_name,
                    "timestamp": ts,
                    "status": "UNREVIEWED",
                    "confidence": 86,
                    "payload_snippet": f"pid={pid} parent={parent_bin} cmd={cmd_full[:240]}",
                    "geo_origin": "UNKNOWN",
                    "attack_vector": "Host Execution / eBPF Kernel Probe",
                    "rule_id": "EBPF-EXEC-001",
                    "rule_name": "Suspicious Kernel Process Execution",
                    "source": "ebpf-tetragon",
                    "raw_event": {"tetragon": raw, "ocsf": ocsf},
                    "detected_at": ts,
                }
                alert_data["raw_event"]["ocsf_finding"] = to_ocsf_detection_finding(alert_data)
                return {"target_table": "alerts", "data": alert_data}

            return {
                "target_table": "network_events",
                "data": {
                    "id": event_id,
                    "timestamp": ts,
                    "source_ip": "127.0.0.1",
                    "destination_ip": None,
                    "protocol": "SYSCALL",
                    "event_type": "process_exec",
                    "bytes_in": 0,
                    "bytes_out": 0,
                    "packets_in": 0,
                    "packets_out": 0,
                    "application": f"{binary} (pid={pid})",
                    "source": "ebpf-tetragon",
                    "raw_event": {"tetragon": raw, "ocsf": ocsf},
                },
            }

        # 2. Kernel Socket Connect (process_kprobe hooking tcp_connect)
        if "process_kprobe" in raw and isinstance(raw["process_kprobe"], dict):
            pk = raw["process_kprobe"]
            proc = pk.get("process") if isinstance(pk.get("process"), dict) else {}
            args = pk.get("args") if isinstance(pk.get("args"), list) else []
            sock_arg = args[0].get("sock_arg", {}) if args and isinstance(args[0], dict) else {}

            src_ip = sock_arg.get("saddr") or "127.0.0.1"
            dest_ip = sock_arg.get("daddr")
            src_port = sock_arg.get("sport")
            dest_port = sock_arg.get("dport")
            proto = str(sock_arg.get("protocol") or "IPPROTO_TCP").replace("IPPROTO_", "")
            binary = str(proc.get("binary") or "unknown")
            pid = int(proc.get("pid") or 0)

            event_id = self._deterministic_id(
                f"ebpf_sock_{ts}_{node_name}_{pid}_{src_ip}_{dest_ip}_{dest_port}"
            )
            ev = {
                "id": event_id,
                "timestamp": ts,
                "source_ip": src_ip,
                "source_port": src_port,
                "destination_ip": dest_ip,
                "destination_port": dest_port,
                "protocol": proto,
                "event_type": "ebpf_connect",
                "bytes_in": 0,
                "bytes_out": 0,
                "packets_in": 0,
                "packets_out": 0,
                "application": f"{binary} (pid={pid})",
                "source": "ebpf-tetragon",
            }
            ev["raw_event"] = {"tetragon": raw, "ocsf": to_ocsf_network_activity(ev)}
            return {"target_table": "network_events", "data": ev}

        return None

    def parse_file_once(self) -> List[Dict[str, Any]]:
        if not self.log_path.exists():
            return []
        normalized: List[Dict[str, Any]] = []
        with open(self.log_path, "r", encoding="utf-8", errors="ignore") as f:
            for line in f:
                s = line.strip()
                if not s:
                    continue
                try:
                    raw = json.loads(s)
                except json.JSONDecodeError:
                    continue
                item = self.normalize_tetragon_event(raw)
                if item:
                    normalized.append(item)
        return normalized
