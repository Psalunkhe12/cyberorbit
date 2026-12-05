import unittest
from unittest.mock import patch

from backend.collector.stream_bus import TelemetryStreamBus
from backend.response.soar_adapters import NftablesFirewallAdapter, WebhookNotifierAdapter
from backend.threat_intel.feed_sync import ThreatFeedSyncer


class TestSoarStreamAndFeedSync(unittest.TestCase):
    def test_memory_stream_bus_publish_read_ack(self):
        bus = TelemetryStreamBus(stream_name="test.stream", redis_url="")
        self.assertEqual(bus.backend_mode, "memory")

        published = bus.publish_batch([{"id": "e1"}, {"id": "e2"}])
        self.assertEqual(published, 2)

        batch = bus.read_batch("detectors", "worker-1", count=10)
        self.assertEqual(len(batch), 2)
        self.assertEqual(batch[0][1]["id"], "e1")

        acked = bus.ack("detectors", [msg_id for msg_id, _ in batch])
        self.assertEqual(acked, 2)

    def test_cisa_kev_normalization_and_dry_run(self):
        sample_catalog = {
            "vulnerabilities": [
                {
                    "cveID": "CVE-2026-1001",
                    "vendorProject": "Acme",
                    "product": "Gateway",
                    "vulnerabilityName": "Acme Gateway Auth Bypass",
                    "dateAdded": "2026-10-20",
                    "knownRansomwareCampaignUse": "Known",
                }
            ]
        }
        syncer = ThreatFeedSyncer()
        result = syncer.sync_once(catalog_override=sample_catalog, limit=5)
        self.assertEqual(result["mode"], "dry_run")
        self.assertEqual(result["count"], 1)
        rec = result["records"][0]
        self.assertEqual(rec["target_code"], "CVE-2026-1001")
        self.assertEqual(rec["risk_label"], "CRITICAL")
        self.assertEqual(rec["risk_score"], 92)

    def test_nftables_adapter_validates_ip_and_respects_dry_run(self):
        adapter = NftablesFirewallAdapter(active=False)
        res = adapter.block_ip("198.51.100.44", duration_minutes=30)
        self.assertEqual(res["status"], "DRY_RUN")
        self.assertIn("198.51.100.44", res["command_executed"])

        # Rejects command-injection attempt via invalid IP
        with self.assertRaises(ValueError):
            adapter.block_ip("198.51.100.44; rm -rf /")

        with patch("backend.response.soar_adapters.subprocess.run") as mock_run:
            live_adapter = NftablesFirewallAdapter(active=True)
            live_res = live_adapter.block_ip("203.0.113.9", duration_minutes=15)
            self.assertEqual(live_res["status"], "EXECUTED")
            mock_run.assert_called_once()

    def test_webhook_notifier_dry_run(self):
        notifier = WebhookNotifierAdapter(webhook_url="")
        res = notifier.notify("Critical SQLi Alert", "CRITICAL", {"ip": "203.0.113.5"})
        self.assertEqual(res["sent"], False)
        self.assertEqual(res["mode"], "dry_run")


if __name__ == "__main__":
    unittest.main()
