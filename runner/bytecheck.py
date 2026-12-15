"""Checks the class files compiled from a reader's code before they run.

The rule: a reader's code may only use what the exercise's own trusted code (the starter and the
reference solution) already uses, plus a small set of plain-Java packages. Some members are never
allowed, even in those packages: starting processes, reading the environment or system
properties, exiting the JVM, reflection and class loading. Spring expressions ("#{...}" in
annotations such as @Value) are refused too, because they can reach any class.

This is a first gate, not the sandbox: the runner also runs the code as an unprivileged user,
without network where the host allows it, with time and memory limits, in a container that holds
no secrets.
"""

from __future__ import annotations

import re
import struct
from dataclasses import dataclass, field
from pathlib import Path

# Plain-Java packages any exercise may use.
SAFE_PACKAGES = {
    "java/lang",
    "java/util",
    "java/util/function",
    "java/util/stream",
    "java/util/concurrent",
    "java/util/concurrent/atomic",
    "java/util/concurrent/locks",
    "java/time",
    "java/time/format",
    "java/time/temporal",
    "java/math",
    "java/text",
}

# Single classes from other packages that any exercise may use.
SAFE_CLASSES = {
    "java/io/PrintStream",  # System.out.println
    "java/io/Serializable",
    "java/io/IOException",
    "java/io/UncheckedIOException",
}

# Classes that are never allowed, whatever the exercise uses.
DENIED_CLASSES = {
    "java/lang/Runtime",
    "java/lang/ProcessBuilder",
    "java/lang/ProcessBuilder$Redirect",
    "java/lang/Process",
    "java/lang/ProcessHandle",
    "java/lang/ClassLoader",
    "java/lang/Module",
    "java/lang/ModuleLayer",
    "java/lang/Package",
    "java/lang/SecurityManager",
    "java/lang/StackWalker",
    "java/lang/Thread$Builder",  # fine in itself, but keeps the thread rules simple
}

# Packages that are never allowed, even if trusted code happened to use them.
DENIED_PACKAGE_PREFIXES = (
    "java/lang/reflect",
    "java/lang/invoke",
    "java/lang/foreign",
    "java/lang/instrument",
    "java/net",
    "java/nio/file",
    "java/nio/channels",
    "java/io/File",  # class-name prefix: File, FileInputStream, FileOutputStream, FileReader...
    "java/io/RandomAccessFile",
    "javax/script",
    "javax/tools",
    "sun/",
    "jdk/",
    "com/sun/",
    "org/springframework/util/ReflectionUtils",
    "org/springframework/expression",
    "org/springframework/core/io",
)

# Members refused on otherwise allowed classes.
DENIED_MEMBERS = {
    "java/lang/System": {
        "exit", "getenv", "getProperty", "getProperties", "setProperty", "setProperties", "clearProperty",
        "load", "loadLibrary", "mapLibraryName", "setIn", "setOut", "setErr", "setSecurityManager",
        "getSecurityManager", "console", "inheritedChannel", "getLogger",
    },
    "java/lang/Thread": {
        "getContextClassLoader", "setContextClassLoader", "setDefaultUncaughtExceptionHandler",
        "getAllStackTraces", "stop", "suspend", "resume",
    },
}
# On java.lang.Class only these members are allowed (everything else is reflection).
CLASS_ALLOWED_MEMBERS = {"getName", "getSimpleName", "equals", "hashCode", "toString", "isInstance", "cast", "desiredAssertionStatus"}

# invokedynamic bootstrap methods that javac emits for lambdas, string concatenation, records and switches.
ALLOWED_BOOTSTRAPS = {
    ("java/lang/invoke/LambdaMetafactory", "metafactory"),
    ("java/lang/invoke/LambdaMetafactory", "altMetafactory"),
    ("java/lang/invoke/StringConcatFactory", "makeConcatWithConstants"),
    ("java/lang/runtime/ObjectMethods", "bootstrap"),
    ("java/lang/runtime/SwitchBootstraps", "typeSwitch"),
    ("java/lang/runtime/SwitchBootstraps", "enumSwitch"),
}

# Types javac names in every class that has a lambda (bootstrap signatures, InnerClasses). Mentioning
# them is harmless; calling anything on them is still refused below.
INVOKE_TYPES = {
    "java/lang/invoke/MethodHandles",
    "java/lang/invoke/MethodHandles$Lookup",
    "java/lang/invoke/MethodType",
    "java/lang/invoke/MethodHandle",
    "java/lang/invoke/CallSite",
}

TYPE_IN_DESCRIPTOR = re.compile(r"L([A-Za-z0-9_$/]+);")


@dataclass
class ClassInfo:
    name: str
    source_file: str | None
    classes: set[str] = field(default_factory=set)  # class names referenced anywhere
    members: set[tuple[str, str]] = field(default_factory=set)  # (owner, member) actually used
    strings: list[str] = field(default_factory=list)  # every UTF-8 constant


def parse_class(data: bytes) -> ClassInfo:
    if data[:4] != b"\xca\xfe\xba\xbe":
        raise ValueError("not a class file")
    count = struct.unpack(">H", data[8:10])[0]
    pos = 10
    cp: list = [None] * count
    i = 1
    while i < count:
        tag = data[pos]
        if tag == 1:  # Utf8
            ln = struct.unpack(">H", data[pos + 1 : pos + 3])[0]
            cp[i] = ("utf8", data[pos + 3 : pos + 3 + ln].decode("utf-8", "replace"))
            pos += 3 + ln
        elif tag in (3, 4):  # Integer, Float
            cp[i] = ("num",)
            pos += 5
        elif tag in (5, 6):  # Long, Double take two slots
            cp[i] = ("num",)
            pos += 9
            i += 1
        elif tag in (7, 8, 16, 19, 20):  # Class, String, MethodType, Module, Package
            cp[i] = ({7: "class", 8: "string", 16: "mtype", 19: "module", 20: "package"}[tag], struct.unpack(">H", data[pos + 1 : pos + 3])[0])
            pos += 3
        elif tag in (9, 10, 11, 12):  # Fieldref, Methodref, InterfaceMethodref, NameAndType
            a, b = struct.unpack(">HH", data[pos + 1 : pos + 5])
            cp[i] = ({9: "ref", 10: "ref", 11: "ref", 12: "nat"}[tag], a, b)
            pos += 5
        elif tag == 15:  # MethodHandle
            cp[i] = ("mh", data[pos + 1], struct.unpack(">H", data[pos + 2 : pos + 4])[0])
            pos += 4
        elif tag in (17, 18):  # Dynamic, InvokeDynamic
            a, b = struct.unpack(">HH", data[pos + 1 : pos + 5])
            cp[i] = ("indy", a, b)
            pos += 5
        else:
            raise ValueError(f"unknown constant tag {tag}")
        i += 1

    def utf(k: int) -> str:
        return cp[k][1]

    def class_name(k: int) -> str:
        return utf(cp[k][1])

    this_class = class_name(struct.unpack(">H", data[pos + 2 : pos + 4])[0])

    # Find BootstrapMethods and SourceFile among the class attributes.
    pos += 6
    n_if = struct.unpack(">H", data[pos : pos + 2])[0]
    pos += 2 + 2 * n_if
    for _ in range(2):  # fields, then methods
        n = struct.unpack(">H", data[pos : pos + 2])[0]
        pos += 2
        for _ in range(n):
            pos += 6
            na = struct.unpack(">H", data[pos : pos + 2])[0]
            pos += 2
            for _ in range(na):
                ln = struct.unpack(">I", data[pos + 2 : pos + 6])[0]
                pos += 6 + ln
    source_file = None
    bootstrap_handles: set[int] = set()
    na = struct.unpack(">H", data[pos : pos + 2])[0]
    pos += 2
    for _ in range(na):
        name = utf(struct.unpack(">H", data[pos : pos + 2])[0])
        ln = struct.unpack(">I", data[pos + 2 : pos + 6])[0]
        body = data[pos + 6 : pos + 6 + ln]
        if name == "SourceFile":
            source_file = utf(struct.unpack(">H", body[:2])[0])
        elif name == "BootstrapMethods":
            nb = struct.unpack(">H", body[:2])[0]
            p = 2
            for _ in range(nb):
                ref, nargs = struct.unpack(">HH", body[p : p + 4])
                bootstrap_handles.add(ref)
                p += 4 + 2 * nargs
        pos += 6 + ln

    info = ClassInfo(this_class, source_file)
    bootstrap_refs = {cp[h][2] for h in bootstrap_handles}
    for k, e in enumerate(cp):
        if e is None:
            continue
        kind = e[0]
        if kind == "utf8":
            info.strings.append(e[1])
            for m in TYPE_IN_DESCRIPTOR.finditer(e[1]):
                info.classes.add(m.group(1))
        elif kind == "class":
            n = utf(e[1])
            # Array classes look like [Ljava/lang/String; and are covered by the descriptor scan.
            if not n.startswith("["):
                info.classes.add(n)
        elif kind == "ref":
            owner = class_name(e[1])
            member = utf(cp[e[2]][1])
            if k in bootstrap_refs:
                if (owner, member) not in ALLOWED_BOOTSTRAPS:
                    info.members.add((owner, member))
                continue
            info.members.add((owner.lstrip("["), member))
    # Bootstrap owners (LambdaMetafactory...) appear only as class constants of the bootstrap refs.
    for k in bootstrap_refs:
        owner = class_name(cp[k][1])
        if (owner, utf(cp[cp[k][2]][1])) in ALLOWED_BOOTSTRAPS:
            info.classes.discard(owner)
    return info


def package_of(name: str) -> str:
    return name.rsplit("/", 1)[0] if "/" in name else ""


@dataclass
class Policy:
    packages: set[str]  # packages the trusted code uses, plus SAFE_PACKAGES and the exercise's own
    members: set[tuple[str, str]]  # members the trusted code uses (always allowed)


def baseline(class_files: list[Path]) -> Policy:
    pkgs = set(SAFE_PACKAGES)
    members: set[tuple[str, str]] = set()
    for f in class_files:
        info = parse_class(f.read_bytes())
        pkgs.add(package_of(info.name))
        for c in info.classes:
            pkgs.add(package_of(c))
        members |= info.members
    return Policy(pkgs, members)


def problems(info: ClassInfo, policy: Policy) -> list[str]:
    out: list[str] = []

    def dotted(n: str) -> str:
        return n.replace("/", ".").replace("$", ".")

    for c in sorted(info.classes):
        if c == info.name or c in INVOKE_TYPES:
            continue
        if c in DENIED_CLASSES or c.startswith(DENIED_PACKAGE_PREFIXES):
            out.append(f"uses {dotted(c)}, which isn't allowed here")
        elif package_of(c) not in policy.packages and c not in SAFE_CLASSES:
            out.append(f"uses {dotted(c)}, from a package this exercise doesn't need")
    for owner, member in sorted(info.members):
        if (owner, member) in policy.members:
            continue
        if owner in DENIED_CLASSES or owner.startswith(DENIED_PACKAGE_PREFIXES):
            out.append(f"calls {dotted(owner)}.{member}, which isn't allowed here")
            continue
        if owner == "java/lang/Class" and member not in CLASS_ALLOWED_MEMBERS:
            out.append(f"calls Class.{member}, which is reflection")
        elif member in DENIED_MEMBERS.get(owner, ()):
            out.append(f"calls {dotted(owner).rsplit('.', 1)[-1]}.{member}, which isn't allowed here")
    for s in info.strings:
        if "#{" in s:
            out.append("has a Spring expression (#{...}), which isn't allowed here")
            break
    # dedupe, keep order
    seen: set[str] = set()
    return [p for p in out if not (p in seen or seen.add(p))]
