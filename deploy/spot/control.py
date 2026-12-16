"""GitHub control plane only. The one-job runner executes the build and R2 publication."""
import base64, hashlib, json, os, re, secrets, subprocess, sys, time
from pathlib import Path

group = "omniwright-spot"
root = Path(__file__).resolve().parent
repo = os.environ["GITHUB_REPOSITORY"]
branch = os.environ["GITHUB_REF"]
if not re.fullmatch(r"Omni-Wright/Omniwright(?:-Code|-UIUX|-Image|-Video)?", repo):
    raise SystemExit("Unexpected source repository")
if branch not in ("refs/heads/linux-build", "refs/heads/windows-build"):
    raise SystemExit("Expected an OS release branch")
windows = branch.endswith("/windows-build")
job = repo + ":" + os.environ["GITHUB_RUN_ID"] + ":" + os.environ["GITHUB_RUN_ATTEMPT"]
name = "ow" + hashlib.sha256(job.encode()).hexdigest()[:13]
api = "repos/" + repo + "/actions/runners"


def run(*args, payload=None):
    p = subprocess.run(args, input=payload, stdout=subprocess.PIPE, text=True)
    if p.returncode:
        raise RuntimeError("Failed: " + " ".join(args[:3]))
    return json.loads(p.stdout) if p.stdout.strip() else {}


def az(*args):
    return run("az", *args, "--only-show-errors", "--output", "json")


def registered():
    rows = run("gh", "api", api + "?per_page=100")["runners"]
    return next((r for r in rows if r["name"] == name), None)


def start():
    platform = "win" if windows else "linux"
    suffix = ".zip" if windows else ".tar.gz"
    release = run("curl","--retry","3","--fail","--silent","--show-error","https://api.github.com/repos/actions/runner/releases/latest")
    asset = next(a for a in release["assets"] if a["name"].startswith("actions-runner-"+platform+"-x64-") and a["name"].endswith(suffix))
    if not re.fullmatch(r"sha256:[0-9a-f]{64}", asset.get("digest") or ""):
        raise RuntimeError("GitHub runner checksum missing")
    size = os.environ.get("SPOT_SIZE") or "Standard_E2as_v5"
    print("Spot only",name,size,platform,flush=True)
    az("deployment","group","create","-g",group,"-n",name,"--template-file",str(root/"vm.json"),
       "--parameters","name="+name,"windows="+str(windows).lower(),"size="+size,
       "adminPassword=Ow!9"+secrets.token_urlsafe(32))
    jit = run("gh","api",api+"/generate-jitconfig","--method","POST","--input","-",
              payload=json.dumps({"name":name,"labels":["self-hosted",name],"runner_group_id":1,"work_folder":"_work"}))
    config = jit["encoded_jit_config"]
    print("::add-mask::"+config,flush=True)
    script = root / ("start.ps1" if windows else "start.sh")
    tools = (root / ("windows-tools.ps1" if windows else "linux-tools.sh")).read_bytes()
    encoded = base64.b64encode(tools).decode()
    init = script.read_text().replace("TOOLS_B64",encoded)
    az("vm","run-command","create","-g",group,"--vm-name",name,"--run-command-name","bootstrap",
       "--script",init,"--async-execution","true","--timeout-in-seconds","1500",
       "--parameters","download="+asset["browser_download_url"],"digest="+asset["digest"][7:],
       "--protected-parameters","jit="+config)
    for _ in range(75):
        runner = registered()
        if runner and runner["status"]=="online":
            with open(os.environ["GITHUB_OUTPUT"],"a") as output:
                print("label="+name,file=output)
            return
        state = az("vm","run-command","show","-g",group,"--vm-name",name,"--run-command-name","bootstrap","--expand","instanceView").get("instanceView") or {}
        if state.get("executionState") in ("Failed","TimedOut","Canceled"):
            raise RuntimeError("Runner setup failed, exit code "+str(state.get("exitCode")))
        time.sleep(8)
    raise RuntimeError("Temporary runner did not connect")


def cleanup():
    # Each name includes repo, run and attempt. Never remove another run's resources.
    expected = {name+s for s in ("","-os","-ip","-nic","-vnet","-nsg")}
    deployment = next((d for d in az("deployment","group","list","-g",group) if d["name"]==name),None)
    if deployment and deployment["properties"]["provisioningState"] in ("Running","Accepted"):
        az("deployment","group","cancel","-g",group,"-n",name)
        time.sleep(10)
    for attempt in range(6):
        rows = {r["name"]:r["id"] for r in az("resource","list","-g",group) if r["name"] in expected}
        if not rows:
            break
        for suffix in ("","-nic","-ip","-os","-vnet","-nsg"):
            if name+suffix in rows:
                try:
                    az("resource","delete","--ids",rows[name+suffix])
                except RuntimeError:
                    pass  # VM deletion also removes the NIC and disk. Verify inventory below.
        time.sleep(6)
    if any(r["name"] in expected for r in az("resource","list","-g",group)):
        raise RuntimeError("Orphaned resources, inspect "+name)
    print("Verified no VM, disk, IP or network remains for",name)
    runner = registered()
    if runner:
        run("gh","api","--method","DELETE",api+"/"+str(runner["id"]))


if __name__ == "__main__":
    {"start":start,"cleanup":cleanup}[sys.argv[1]]()
