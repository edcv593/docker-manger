from unittest import TestCase
from unittest.mock import patch
from test_web import center
from console_views import pages


class Console(TestCase):
    def setUp(self):
        center.worker_started = True
        self.web = center.app.test_client()
        self.auth = {"Authorization":"Basic YWRtaW46dGVzdC1vbmx5"}
        mock = patch("console_views.docker.from_env")
        self.addCleanup(mock.stop)
        self.engine = mock.start().return_value
        api = self.api = self.engine.api
        api.df.return_value = dict(Images=[],Containers=[],Volumes=[],BuildCache=[],LayersSize=0)
        api.info.return_value = dict(Name="Osaka",NCPU=4,ServerVersion="27.5")
        api.containers.return_value = [dict(Id=str(n),Names=["/"+name],ImageID="active",
            State="running" if n!=2 else "exited",Image="example:latest",Ports=[dict(
                PublicPort=8080+n,PrivatePort=80,Type="tcp",IP="127.0.0.1")])
            for n,name in enumerate(["uptime-kuma","actual-budget","whoami","redis","it-tools","zabbix"])]
        api.images.return_value = [dict(Id=i,Created=1800000000,Size=20000000,RepoTags=tags)
            for i,tags in [("active",[]),("tagged",["test:latest"]),("sha256:"+"a"*64,[])]]
        api.volumes.return_value = {"Volumes":[dict(Name="db",Driver="local")]}
        api.networks.return_value = [dict(Name="default",Driver="bridge")]
        self.engine.events.return_value.__iter__.return_value = [
            dict(time=1800000000+i*100,Action=action,Actor=dict(Attributes=dict(name=c["Names"][0][1:])))
            for i,(action,c) in enumerate(zip(["create","start","stop","start","create","start"],api.containers.return_value))]

    def test_views(self):
        for page in pages:
            response = self.web.get("/docker/"+page,headers=self.auth)
            self.assertEqual(response.status_code,200)
            self.assertNotIn("未能读取",response.text)
        self.assertEqual(self.web.get("/docker/resources").status_code,401)
        self.assertEqual(self.web.get("/docker/resources",headers=self.auth).status_code,200)

    def test_cleanup(self):
        url = "/docker/cleanup"
        self.web.get(url,headers=self.auth)
        with self.web.session_transaction() as session:
            token = session["csrf"]
        for image in ("active","tagged","missing"):
            self.assertEqual(self.web.post(url,headers=self.auth,data=dict(csrf=token,image=image)).status_code,409)
        self.api.remove_image.assert_not_called()
        target = "sha256:"+"a"*64
        self.assertEqual(self.web.post(url,headers=self.auth,data=dict(csrf=token,image=target)).status_code,409)
        self.api.remove_image.assert_not_called()

    def test_image_links(self):
        from console_views import images
        from unittest.mock import patch
        self.api.images.return_value[0]["RepoTags"] = ["demo:latest","demo:1"]
        with patch("console_views.discovery.cache",return_value={
            "0":("example:latest",1700000000,{"kind":"upgrade"},""),
            "1":("example:latest",1700000000,{"kind":"none","failure":"timeout"},"")
        }):
            rows = images(self.api,center.status_db)
        self.assertEqual(len(rows[0]["links"]),6)
        self.assertEqual(len(rows[0]["tags"]),2)
        self.assertTrue(rows[0]["update"])
        self.assertEqual(rows[0]["links"][1]["status"],"检查异常")
        self.assertFalse(rows[1]["update"])
        self.assertEqual(rows[1]["links"],[])
