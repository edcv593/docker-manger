import json
import unittest
from unittest.mock import patch
from types import SimpleNamespace
from updates import check, config_digest, version_tags

class TestUpdates(unittest.TestCase):
    def setUp(self):
        self.image = {"Os": "linux", "Architecture": "amd64"}
        self.entry = {"Descriptor": {"platform": {"os": "linux", "architecture": "amd64"}},
                      "OCIManifest": {"config": {"digest": "sha256:abc"}}}

    def test_multiarch(self):
        other = {"Descriptor": {"platform": {"os": "linux", "architecture": "arm64"}}}
        self.assertEqual(config_digest([other, self.entry], self.image), "sha256:abc")
        with self.assertRaises(ValueError):
            config_digest([other], self.image)

    def test_update_status(self):
        c = SimpleNamespace(attrs={"Config": {"Image": "example:1"}},
                            image=SimpleNamespace(attrs=self.image, id="sha256:abc"))
        with patch("updates.cli", return_value=json.dumps(self.entry)):
            self.assertEqual(check(c)[0], "已是当前版本")
            c.image.id = "sha256:old"
            self.assertEqual(check(c)[0], "有更新")
        c.attrs["Config"]["Image"] = "example@sha256:abc"
        self.assertEqual(check(c)[0], "固定摘要")

    def test_version_selection_keeps_flavor_and_platform(self):
        from io import BytesIO
        data = {"results":[{"name":"ubuntu-7.4.9"},{"name":"ubuntu-7.4.12"},
                           {"name":"ubuntu-7.4.4"},{"name":"ubuntu-7.4.10-rc1"},
                           {"name":"alpine-7.4.18"},
                           {"name":"ubuntu-7.4.20","images":[{"os":"linux","architecture":"arm64"}]}]}
        with patch("updates.urlopen",return_value=BytesIO(json.dumps(data).encode())):
            tags, _ = version_tags("zabbix/zabbix-java-gateway:ubuntu-7.4.5", self.image)
        self.assertEqual(tags, ["ubuntu-7.4.12", "ubuntu-7.4.9"])