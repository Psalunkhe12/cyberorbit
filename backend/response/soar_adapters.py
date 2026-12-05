import ipaddress
import json
import os
import subprocess
import urllib.request
from datetime import datetime, timezone
from typing import Any, Dict, Optional

from backend.response.firewall import FirewallAdapter


class NftablesFirewallAdapter(FirewallAdapter):
    """
    Linux nftables Firewall Adapter.
    Validates IP addresses strictly via ipaddress to prevent command injection,
    and executes OS commands ONLY when ENABLE_ACTIVE_CONTAINMENT=true.
    """

    def __init__(
        self,
        table_name: str = "inet filter",
        set_name: str = "cyberorbit_blocklist",
        active: Optional[bool] = None,
    ):
        self.table_name = table_name
        self.set_name = set_name
        self.active = (
            active
            if active is not None
            else os.getenv("ENABLE_ACTIVE_CONTAINMENT", "false").lower() == "true"
        )

    @property
    def adapter_name(self) -> str:
        return "NftablesFirewallAdapter"

    @staticmethod
    def _validate_ip(ip_str: str) -> str:
        parsed = ipaddress.ip_address(str(ip_str).strip())
        return str(parsed)

    def _run_or_dry_run(self, action: str, target: str, cmd_args: list[str], details: str) -> Dict[str, Any]:
        timestamp = datetime.now(timezone.utc).isoformat()
        cmd_str = " ".join(cmd_args)

        if not self.active:
            return {
                "action": action,
                "target": target,
                "status": "DRY_RUN",
                "command_executed": f"[DRY-RUN] {cmd_str}",
                "timestamp": timestamp,
                "details": f"{details} (Set ENABLE_ACTIVE_CONTAINMENT=true to apply on Linux nftables.)",
                "adapter": self.adapter_name,
            }

        subprocess.run(cmd_args, check=True, capture_output=True, text=True, timeout=5)
        return {
            "action": action,
            "target": target,
            "status": "EXECUTED",
            "command_executed": cmd_str,
            "timestamp": timestamp,
            "details": details,
            "adapter": self.adapter_name,
        }

    def block_ip(self, ip_address: str, duration_minutes: int = 60) -> Dict[str, Any]:
        valid_ip = self._validate_ip(ip_address)
        family, table = self.table_name.split(" ", 1)
        cmd = [
            "nft",
            "add",
            "element",
            family,
            table,
            self.set_name,
            f"{{ {valid_ip} timeout {max(1, int(duration_minutes))}m }}",
        ]
        return self._run_or_dry_run(
            "BLOCK_IP",
            valid_ip,
            cmd,
            f"Blocked {valid_ip} in nftables set {self.set_name} for {duration_minutes}m.",
        )

    def unblock_ip(self, ip_address: str) -> Dict[str, Any]:
        valid_ip = self._validate_ip(ip_address)
        family, table = self.table_name.split(" ", 1)
        cmd = ["nft", "delete", "element", family, table, self.set_name, f"{{ {valid_ip} }}"]
        return self._run_or_dry_run(
            "UNBLOCK_IP",
            valid_ip,
            cmd,
            f"Removed {valid_ip} from nftables set {self.set_name}.",
        )

    def isolate_host(self, host_identifier: str) -> Dict[str, Any]:
        valid_ip = self._validate_ip(host_identifier)
        return self.block_ip(valid_ip, duration_minutes=1440)

    def monitor_host(self, host_identifier: str) -> Dict[str, Any]:
        valid_ip = self._validate_ip(host_identifier)
        return {
            "action": "MONITOR_HOST",
            "target": valid_ip,
            "status": "DRY_RUN" if not self.active else "EXECUTED",
            "command_executed": f"tcpdump -i any host {valid_ip} -c 500",
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "details": f"Packet capture monitor prepared for {valid_ip}.",
            "adapter": self.adapter_name,
        }


class WebhookNotifierAdapter:
    """
    Sends structured SOC escalation / containment notifications to Slack, Discord,
    or PagerDuty webhooks when SOAR_WEBHOOK_URL is configured.
    """

    def __init__(self, webhook_url: Optional[str] = None, timeout_sec: int = 5):
        self.webhook_url = (
            webhook_url if webhook_url is not None else os.getenv("SOAR_WEBHOOK_URL", "")
        ).strip()
        self.timeout_sec = timeout_sec

    def notify(self, title: str, severity: str, details: Dict[str, Any]) -> Dict[str, Any]:
        payload = {
            "text": f"[CyberOrbit {severity}] {title}",
            "severity": severity,
            "details": details,
            "timestamp": datetime.now(timezone.utc).isoformat(),
        }
        if not self.webhook_url:
            return {"sent": False, "mode": "dry_run", "payload": payload}

        req = urllib.request.Request(
            self.webhook_url,
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=self.timeout_sec) as resp:
            return {"sent": True, "status_code": resp.status, "payload": payload}
