import json
import unittest
from unittest.mock import patch
from types import SimpleNamespace
from updates import check, config_digest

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
