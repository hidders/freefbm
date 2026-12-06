"""Validates data graphs against one SHACL shapes graph with pySHACL, read as
they are (no inference), and prints one JSON line per data graph:

  {"file": ..., "conforms": bool, "results": [{"checks": [...], "component": ...,
   "shape": ..., "focus": ..., "path": ..., "value": ..., "message": ...}]}

"checks" are the ffbm:checks of the result's source shape and of its SPARQL
constraint (sh:sourceConstraint): the keys of the FreeFBM constraints the shape
checks. Used by scripts/owl-coverage-check.mjs.

  python3 shacl_validate.py shapes.ttl data1.ttl data2.ttl ...
"""
import json
import sys

from pyshacl import validate
from rdflib import Graph, Namespace, URIRef
from rdflib.namespace import RDF

SH = Namespace("http://www.w3.org/ns/shacl#")
FFBM = Namespace("https://freefbm.org/ns/owl#")


def main():
    shapes = Graph().parse(sys.argv[1], format="turtle")
    for path in sys.argv[2:]:
        data = Graph().parse(path, format="turtle")
        conforms, report, _ = validate(data, shacl_graph=shapes, inference="none", advanced=True)
        results = []
        for r in report.subjects(RDF.type, SH.ValidationResult):
            checks = set()
            for prop in (SH.sourceShape, SH.sourceConstraint):
                for src in report.objects(r, prop):
                    for k in shapes.objects(src, FFBM.checks):
                        checks.add(str(k))
            one = lambda p: (lambda v: None if v is None else str(v))(report.value(r, p))
            results.append({
                "checks": sorted(checks),
                "component": one(SH.sourceConstraintComponent),
                "shape": one(SH.sourceShape) if isinstance(report.value(r, SH.sourceShape), URIRef) else None,
                "focus": one(SH.focusNode),
                "path": one(SH.resultPath),
                "value": one(SH.value),
                "message": one(SH.resultMessage),
            })
        print(json.dumps({"file": path, "conforms": bool(conforms), "results": results}), flush=True)


if __name__ == "__main__":
    main()
