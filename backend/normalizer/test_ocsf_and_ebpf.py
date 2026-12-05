import json
import tempfile
import unittest
from pathlib import Path

from backend.collector.ebpf_collector import EbpfTetragonCollector
from backend.ml.detector import MLDetector
from backend.normalizer.ocsf import (
    OCSF_VERSION,
    to_ocsf_detection_finding,
    to_ocsf_network_activity,
)


class TestOcsfEbpfAndExplainableMl(unittest.TestCase):
    def test_ocsf_network_and_finding_mapping(self):
        ev = {
            "timestamp": "2026-10-30T12:00:00Z",
            "source_ip": "10.0.0.5",
            "source_port": 51000,
            "destination_ip": "93.184.216.34",
            "destination_port": 443,
            "protocol": "TCP",
            "event_type": "flow",
            "bytes_in": 1200,
            "bytes_out": 3400,
            "packets_in": 10,
            "packets_out": 12,
            "source": "suricata",
        }
        ocsf_net = to_ocsf_network_activity(ev)
        self.assertEqual(ocsf_net["metadata"]["version"], OCSF_VERSION)
        self.assertEqual(ocsf_net["class_uid"], 4001)
        self.assertEqual(ocsf_net["src_endpoint"]["ip"], "10.0.0.5")
        self.assertEqual(ocsf_net["traffic"]["bytes_out"], 3400)

        alert = {
            "id": "al-1",
            "severity": "CRITICAL",
            "event": "SQL Injection",
            "ip": "198.51.100.10",
            "dest_ip": "10.0.0.2",
            "asset": "auth-gateway-01",
            "rule_id": "RL-1001",
            "confidence": 95,
            "timestamp": "2026-10-30T12:00:05Z",
        }
        ocsf_find = to_ocsf_detection_finding(alert)
        self.assertEqual(ocsf_find["class_uid"], 2004)
        self.assertEqual(ocsf_find["severity_id"], 5)
        self.assertEqual(ocsf_find["finding_info"]["analytic"]["uid"], "RL-1001")

    def test_ebpf_tetragon_exec_and_socket_normalization(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            log_file = Path(tmpdir) / "tetragon.log"
            suspicious_exec = {
                "time": "2026-10-30T12:15:00Z",
                "node_name": "worker-node-01",
                "process_exec": {
                    "process": {
                        "pid": 4242,
                        "uid": 0,
                        "binary": "/tmp/payload_dropper",
                        "arguments": "--connect 203.0.113.80",
                    },
                    "parent": {"binary": "/bin/bash"},
                },
            }
            socket_connect = {
                "time": "2026-10-30T12:15:05Z",
                "node_name": "worker-node-01",
                "process_kprobe": {
                    "process": {"pid": 4242, "binary": "/tmp/payload_dropper"},
                    "args": [
                        {
                            "sock_arg": {
                                "saddr": "10.0.0.15",
                                "sport": 49152,
                                "daddr": "203.0.113.80",
                                "dport": 4444,
                                "protocol": "IPPROTO_TCP",
                            }
                        }
                    ],
                },
            }
            log_file.write_text(
                json.dumps(suspicious_exec) + "\n" + json.dumps(socket_connect) + "\n",
                encoding="utf-8",
            )

            collector = EbpfTetragonCollector(log_path=log_file)
            records = collector.parse_file_once()
            self.assertEqual(len(records), 2)
            self.assertEqual(records[0]["target_table"], "alerts")
            self.assertEqual(records[0]["data"]["rule_id"], "EBPF-EXEC-001")
            self.assertEqual(records[0]["data"]["raw_event"]["ocsf"]["class_uid"], 1007)
            self.assertEqual(records[1]["target_table"], "network_events")
            self.assertEqual(records[1]["data"]["destination_ip"], "203.0.113.80")
            self.assertEqual(records[1]["data"]["raw_event"]["ocsf"]["class_uid"], 4001)

    def test_ml_detector_includes_explainable_feature_attributions(self):
        detector = MLDetector()
        result = detector.detect_anomaly(
            {
                "duration": 0.1,
                "packets_in": 9000,
                "packets_out": 100,
                "bytes_in": 9000000,
                "bytes_out": 50000,
                "destination_port": 22,
            },
            context_stats={
                "unique_destination_count": 45,
                "failed_connection_count": 120,
                "dns_request_count": 10,
            },
        )
        self.assertIn("anomaly_score", result)
        self.assertIn("top_contributing_features", result)
        self.assertEqual(len(result["top_contributing_features"]), 3)
        self.assertIn("feature", result["top_contributing_features"][0])
        self.assertIn("z_score", result["top_contributing_features"][0])


if __name__ == "__main__":
    unittest.main()
