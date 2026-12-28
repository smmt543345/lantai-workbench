#!/usr/bin/env python3
"""Plugin development CLI: init / pack / doctor (standard library only)."""

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import zipfile
from pathlib import Path

ID_PATTERN = re.compile(r"^com\.[a-zA-Z0-9][a-zA-Z0-9-]*(\.[a-zA-Z0-9][a-zA-Z0-9-]*)*$")
EXCLUDE_DIRS = {".git", "__pycache__", "node_modules", ".pytest_cache"}
PERMISSION_FIELDS = ("projectRead", "projectWrite", "network", "subprocess", "files")


def project_root() -> Path:
    return Path(__file__).resolve().parent.parent


def parse_yaml(text: str):
    script = (
        "const fs=require('fs');const YAML=require('yaml');"
        "const t=fs.readFileSync(0,'utf8');"
        "const v=YAML.parse(t);"
        "process.stdout.write(JSON.stringify(v===undefined?null:v));"
    )
    env = dict(os.environ)
    node_modules = str(project_root() / "node_modules")
    env["NODE_PATH"] = node_modules + (os.pathsep + env["NODE_PATH"] if env.get("NODE_PATH") else "")
    try:
        proc = subprocess.run(
            ["node", "-e", script],
            input=text.encode("utf-8"),
            capture_output=True,
            cwd=str(project_root()),
            env=env,
            timeout=20,
        )
    except FileNotFoundError:
        raise RuntimeError("未找到 node 可执行文件，doctor 需要 Node 来解析 YAML 清单")
    except subprocess.TimeoutExpired:
        raise RuntimeError("调用 Node 解析 YAML 超时")
    if proc.returncode != 0:
        stderr = proc.stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"YAML 解析失败：{stderr or proc.stdout.decode('utf-8', errors='replace')}")
    return json.loads(proc.stdout.decode("utf-8"))


def load_manifest_from_text(name: str, text: str):
    if name.endswith(".json"):
        return json.loads(text)
    return parse_yaml(text)


def read_manifest_from_dir(dir_path: Path):
    for fname in ("plugin.yaml", "plugin.json"):
        fp = dir_path / fname
        if fp.is_file():
            return fname, fp.read_text(encoding="utf-8")
    raise ValueError("目录中缺少 plugin.yaml 或 plugin.json")


def validate_manifest_data(data, has_file):
    errors = []
    if not isinstance(data, dict):
        return ["清单内容不是对象（mapping）"]
    pid = data.get("id")
    if not isinstance(pid, str) or not ID_PATTERN.match(pid):
        errors.append(f"id 不合法（需形如 com.example.xxx）：{pid!r}")
    if not isinstance(data.get("name"), str) or not data.get("name", "").strip():
        errors.append("缺少必填字段 name（非空字符串）")
    if not isinstance(data.get("version"), str) or not data.get("version", "").strip():
        errors.append("缺少必填字段 version（非空字符串）")
    runtime = data.get("runtime")
    if runtime not in ("declarative", "python-sidecar"):
        errors.append(f"runtime 必须是 declarative 或 python-sidecar：{runtime!r}")
    if runtime == "python-sidecar":
        entry = data.get("entry")
        if not isinstance(entry, str) or not entry.strip():
            errors.append("python-sidecar 插件必须声明 entry")
        elif not has_file(entry):
            errors.append(f"entry 入口文件不存在：{entry}")
    permissions = data.get("permissions")
    if permissions is not None:
        if not isinstance(permissions, dict):
            errors.append("permissions 必须是对象")
        else:
            for field in PERMISSION_FIELDS:
                val = permissions.get(field)
                if val is not None and (not isinstance(val, list) or not all(isinstance(x, str) for x in val)):
                    errors.append(f"permissions.{field} 必须是字符串数组")
    contributes = data.get("contributes")
    if contributes is not None:
        if not isinstance(contributes, dict):
            errors.append("contributes 必须是对象")
        else:
            for key in ("customFields", "checklists", "exportRecipes", "commands"):
                val = contributes.get(key)
                if val is not None and not isinstance(val, list):
                    errors.append(f"contributes.{key} 必须是数组")
            for cf in contributes.get("customFields") or []:
                if not isinstance(cf, dict) or not cf.get("key") or not cf.get("label") or cf.get("type") not in (
                    "string", "text", "number", "boolean", "enum", "string-list",
                ):
                    errors.append("customFields 每项需包含 key、label 和合法 type")
    return errors


def cmd_init(args):
    target = Path(args.dir).resolve()
    if target.exists() and any(target.iterdir()):
        print(f"ERROR: 目录已存在且非空：{target}", file=sys.stderr)
        return 1
    if not ID_PATTERN.match(args.id):
        print(f"ERROR: id 不合法（需形如 com.example.xxx）：{args.id}", file=sys.stderr)
        return 1
    target.mkdir(parents=True, exist_ok=True)
    qname = json.dumps(args.name, ensure_ascii=False)
    if args.runtime == "declarative":
        manifest = f"""id: {args.id}
name: {qname}
version: 0.1.0
runtime: declarative
defaultEnabled: true
permissions:
  projectRead: []
  network: []
contributes:
  commands:
    - id: extract-dates
      title: 提取年份
      contextTypes: [selection, excerpt]
      action:
        type: extract-regex
        pattern: '\\d{{3,4}}年'
        mode: testimony
"""
        (target / "plugin.yaml").write_text(manifest, encoding="utf-8")
    else:
        manifest = f"""id: {args.id}
name: {qname}
version: 0.1.0
runtime: python-sidecar
entry: main.py
defaultEnabled: true
permissions:
  projectRead: []
  network: []
contributes:
  commands:
    - id: hello
      title: 示例命令
      contextTypes: [selection, project]
"""
        (target / "plugin.yaml").write_text(manifest, encoding="utf-8")
        main_py = '''from hw_sdk import Plugin

plugin = Plugin()


@plugin.command("hello")
def hello(ctx, params):
    text = (params.get("context") or {}).get("selectedText") or ""
    ctx.log("hello command executed")
    return {
        "summary": "示例命令已运行",
        "markdown": f"收到选中文字 {len(text)} 字",
        "changeSet": [],
        "data": {"length": len(text)},
    }


if __name__ == "__main__":
    plugin.run()
'''
        (target / "main.py").write_text(main_py, encoding="utf-8")
    print(f"created: {target}")
    return 0


def cmd_pack(args):
    src = Path(args.dir).resolve()
    if not src.is_dir():
        print(f"ERROR: 插件目录不存在：{src}", file=sys.stderr)
        return 1
    try:
        fname, text = read_manifest_from_dir(src)
        data = load_manifest_from_text(fname, text)
        errors = validate_manifest_data(data, lambda rel: (src / rel).is_file())
        if errors:
            for e in errors:
                print(f"ERROR: {e}", file=sys.stderr)
            return 1
    except Exception as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1

    if args.output:
        out = Path(args.output).resolve()
    else:
        pid = data["id"].replace(".", "-")
        out = src.parent / f"{pid}-{data['version']}.hwpkg"
    out.parent.mkdir(parents=True, exist_ok=True)

    files = []
    for root, dirs, names in os.walk(src):
        dirs[:] = sorted(d for d in dirs if d not in EXCLUDE_DIRS)
        for name in sorted(names):
            if name.endswith(".pyc") or name.endswith(".hwpkg"):
                continue
            full = Path(root) / name
            rel = full.relative_to(src).as_posix()
            files.append((full, rel))

    with zipfile.ZipFile(out, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for full, rel in files:
            zf.write(full, arcname=rel)

    digest = hashlib.sha256(out.read_bytes()).hexdigest()
    print(f"packed: {out}")
    print(f"sha256: {digest}")
    return 0


def cmd_doctor(args):
    target = Path(args.path).resolve()
    errors = []
    infos = []
    if not target.exists():
        print(f"ERROR: 路径不存在：{target}")
        return 1

    try:
        if target.is_dir():
            infos.append(f"检查目录：{target}")
            fname, text = read_manifest_from_dir(target)
            has_file = lambda rel: (target / rel).is_file()
        else:
            infos.append(f"检查压缩包：{target}")
            if not zipfile.is_zipfile(target):
                print("ERROR: 不是有效的 zip/.hwpkg 文件")
                return 1
            with zipfile.ZipFile(target, "r") as zf:
                names = zf.namelist()
                manifest_name = None
                for candidate in ("plugin.yaml", "plugin.json"):
                    if candidate in names:
                        manifest_name = candidate
                        break
                if manifest_name is None:
                    roots = sorted({n.split("/")[0] for n in names if "/" in n})
                    if len(roots) == 1:
                        prefix = roots[0] + "/"
                        for candidate in ("plugin.yaml", "plugin.json"):
                            if prefix + candidate in names:
                                manifest_name = prefix + candidate
                                break
                if manifest_name is None:
                    print("ERROR: 压缩包内未找到 plugin.yaml / plugin.json")
                    return 1
                if "/" in manifest_name:
                    errors.append("清单不在压缩包根目录（建议根目录直接包含 plugin.yaml/plugin.json）")
                prefix = manifest_name.rsplit("/", 1)[0] + "/" if "/" in manifest_name else ""
                fname = manifest_name.rsplit("/", 1)[-1]
                text = zf.read(manifest_name).decode("utf-8")
                has_file = lambda rel: (prefix + rel.replace(os.sep, "/")) in names
    except Exception as exc:
        print(f"ERROR: {exc}")
        return 1

    try:
        data = load_manifest_from_text(fname, text)
    except Exception as exc:
        print(f"ERROR: 清单解析失败：{exc}")
        return 1

    errors.extend(validate_manifest_data(data, has_file))
    for msg in infos:
        print(f"[OK] {msg}")
    if errors:
        for e in errors:
            print(f"[ERROR] {e}")
        return 1
    print(f"[OK] 插件 {data.get('id')} v{data.get('version')}（{data.get('runtime')}）清单与权限结构检查通过")
    return 0


def main(argv=None):
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass
    parser = argparse.ArgumentParser(prog="hw_plugin", description="历史学工作台插件开发工具")
    sub = parser.add_subparsers(dest="subcommand", required=True)

    p_init = sub.add_parser("init", help="创建插件骨架")
    p_init.add_argument("dir")
    p_init.add_argument("--id", required=True)
    p_init.add_argument("--name", required=True)
    p_init.add_argument("--runtime", choices=["declarative", "python-sidecar"], required=True)
    p_init.set_defaults(func=cmd_init)

    p_pack = sub.add_parser("pack", help="打包为 .hwpkg（zip 根目录含清单）")
    p_pack.add_argument("dir")
    p_pack.add_argument("-o", "--output", default=None)
    p_pack.set_defaults(func=cmd_pack)

    p_doc = sub.add_parser("doctor", help="检查插件目录或 .hwpkg/.zip 包")
    p_doc.add_argument("path")
    p_doc.set_defaults(func=cmd_doctor)

    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
