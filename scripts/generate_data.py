import json
import numpy as np
from CoolProp.CoolProp import PropsSI

FLUIDS = ["Water", "R134a", "Nitrogen", "Air"]
PROPS = {"h": "H", "s": "S", "rho": "D", "cp": "C", "cv": "O"}
NT, NP = 80, 50          # grid resolution
NSAT = 60                # saturation table points


def sig(x, n=7):
    """Round to n significant figures; None stays None."""
    if x is None or not np.isfinite(x):
        return None
    return float(f"{x:.{n}g}")


def safe(prop, k1, v1, k2, v2, fluid):
    try:
        return PropsSI(prop, k1, v1, k2, v2, fluid)
    except Exception:
        return None


def build_fluid(fluid):
    Tmin = PropsSI("Tmin", fluid)
    Tmax = min(PropsSI("Tmax", fluid), 1500)
    Pmax = min(PropsSI("pmax", fluid), 1e8)
    Pmin = max(PropsSI("ptriple", fluid) * 1.01, 1e3) if fluid != "Air" else 1e3
    Tcrit = PropsSI("Tcrit", fluid)
    Pcrit = PropsSI("Pcrit", fluid)

    # Axes: linear in T, log in P
    T_axis = np.linspace(Tmin + 1, Tmax, NT)
    P_axis = np.logspace(np.log10(Pmin), np.log10(Pmax), NP)

    grid = {k: [[None] * NP for _ in range(NT)] for k in PROPS}
    for i, T in enumerate(T_axis):
        for j, P in enumerate(P_axis):
            for name, key in PROPS.items():
                grid[name][i][j] = sig(safe(key, "T", T, "P", P, fluid))

    # Saturation table
    sat = []
    try:
        Ttrip = PropsSI("Ttriple", fluid)
        for T in np.linspace(Ttrip + 0.01, Tcrit - 0.01, NSAT):
            sat.append({
                "T": sig(T),
                "Psat": sig(PropsSI("P", "T", T, "Q", 0, fluid)),
                "hf": sig(PropsSI("H", "T", T, "Q", 0, fluid)),
                "hg": sig(PropsSI("H", "T", T, "Q", 1, fluid)),
                "sf": sig(PropsSI("S", "T", T, "Q", 0, fluid)),
                "sg": sig(PropsSI("S", "T", T, "Q", 1, fluid)),
                "rhof": sig(PropsSI("D", "T", T, "Q", 0, fluid)),
                "rhog": sig(PropsSI("D", "T", T, "Q", 1, fluid)),
            })
    except Exception as e:
        print(f"  no saturation table for {fluid}: {e}")

    return {
        "meta": {"Tmin": sig(Tmin), "Tmax": sig(Tmax), "Pmin": sig(Pmin),
                 "Pmax": sig(Pmax), "Tcrit": sig(Tcrit), "Pcrit": sig(Pcrit)},
        "T": [sig(t) for t in T_axis],
        "P": [sig(p) for p in P_axis],
        **grid,
        "sat": sat,
    }


if __name__ == "__main__":
    out = {}
    for f in FLUIDS:
        print("Generating", f)
        out[f] = build_fluid(f)
    with open("data/fluids.json", "w") as fh:
        json.dump(out, fh, separators=(",", ":"))   # no whitespace = smaller file
    print("Done.")