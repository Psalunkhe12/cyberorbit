from datetime import datetime, timezone
from typing import Any, Dict, Optional

OCSF_VERSION = "1.1.0"

SEVERITY_TO_OCSF_ID = {
    "CRITICAL": 5,
    "HIGH": 4,
    "MEDIUM": 3,
    "LOW": 2,
    "INFO": 1,
}


def _iso_to_epoch_ms(ts: Optional[str]) -> int:
    if not ts or not isinstance(ts, str):
        return int(datetime.now(timezone.utc).timestamp() * 1000)
    try:
        cleaned = ts.strip()
        if cleaned.endswith("Z"):
            cleaned = cleaned[:-1] + "+00:00"
        dt = datetime.fromisoformat(cleaned)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return int(dt.timestamp() * 1000)
    except ValueError:
        return int(datetime.now(timezone.utc).timestamp() * 1000)


def to_ocsf_network_activity(event: Dict[str, Any]) -> Dict[str, Any]:
    """
    Maps a normalized CyberOrbit network_events record to OCSF v1.1
    Network Activity (class_uid = 4001, category_uid = 4).
    """
    ts = event.get("timestamp")
    return {
        "metadata": {
            "version": OCSF_VERSION,
            "product": {
                "name": "CyberOrbit Collector",
                "vendor_name": "CyberOrbit",
                "feature": {"name": str(event.get("source") or "suricata")},
            },
        },
        "category_uid": 4,
        "category_name": "Network Activity",
        "class_uid": 4001,
        "class_name": "Network Activity",
        "activity_id": 6,
        "activity_name": str(event.get("event_type") or "Traffic"),
        "severity_id": 1,
        "time": _iso_to_epoch_ms(ts),
        "src_endpoint": {
            "ip": event.get("source_ip"),
            "port": event.get("source_port"),
        },
        "dst_endpoint": {
            "ip": event.get("destination_ip"),
            "port": event.get("destination_port"),
        },
        "connection_info": {
            "protocol_name": str(event.get("protocol") or "UNKNOWN").upper(),
            "direction": "Inbound",
        },
        "traffic": {
            "bytes_in": int(event.get("bytes_in") or 0),
            "bytes_out": int(event.get("bytes_out") or 0),
            "packets_in": int(event.get("packets_in") or 0),
            "packets_out": int(event.get("packets_out") or 0),
        },
    }


def to_ocsf_detection_finding(alert: Dict[str, Any]) -> Dict[str, Any]:
    """
    Maps a normalized CyberOrbit alerts record to OCSF v1.1
    Detection Finding (class_uid = 2004, category_uid = 2).
    """
    sev = str(alert.get("severity") or "MEDIUM").upper()
    return {
        "metadata": {
            "version": OCSF_VERSION,
            "product": {
                "name": "CyberOrbit Detection Engine",
                "vendor_name": "CyberOrbit",
            },
        },
        "category_uid": 2,
        "category_name": "Findings",
        "class_uid": 2004,
        "class_name": "Detection Finding",
        "activity_id": 1,
        "activity_name": "Create",
        "severity_id": SEVERITY_TO_OCSF_ID.get(sev, 3),
        "severity": sev,
        "time": _iso_to_epoch_ms(alert.get("detected_at") or alert.get("timestamp")),
        "finding_info": {
            "uid": alert.get("id"),
            "title": alert.get("event"),
            "types": [alert.get("attack_vector") or "Network Intrusion"],
            "analytic": {
                "uid": alert.get("rule_id"),
                "name": alert.get("rule_name") or alert.get("event"),
            },
        },
        "src_endpoint": {
            "ip": alert.get("ip"),
            "port": alert.get("source_port"),
        },
        "dst_endpoint": {
            "ip": alert.get("dest_ip"),
            "port": alert.get("destination_port"),
            "hostname": alert.get("asset"),
        },
        "confidence_score": alert.get("confidence", 80),
    }


def to_ocsf_process_activity(
    timestamp: str,
    binary: str,
    arguments: str,
    pid: int,
    parent_binary: Optional[str] = None,
    uid: Optional[int] = None,
    node_name: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Maps an eBPF kernel process execution event to OCSF v1.1
    Process Activity (class_uid = 1007, category_uid = 1).
    """
    return {
        "metadata": {
            "version": OCSF_VERSION,
            "product": {
                "name": "CyberOrbit eBPF Sensor",
                "vendor_name": "Cilium Tetragon",
            },
        },
        "category_uid": 1,
        "category_name": "System Activity",
        "class_uid": 1007,
        "class_name": "Process Activity",
        "activity_id": 1,
        "activity_name": "Launch",
        "severity_id": 1,
        "time": _iso_to_epoch_ms(timestamp),
        "device": {"hostname": node_name or "linux-host"},
        "actor": {
            "user": {"uid": str(uid) if uid is not None else "unknown"},
            "process": {"name": parent_binary or "unknown"},
        },
        "process": {
            "pid": pid,
            "name": binary,
            "cmd_line": arguments,
        },
    }
