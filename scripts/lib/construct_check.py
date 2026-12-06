"""Runs the CONSTRUCT queries of an OWL export's .derive.rq file on a data
graph that leaves the derived elements out, in order (a query marked "reads
itself" again until it adds nothing), and compares the result with the data
graph that holds them (isomorphic: reified facts are blank nodes there).

    python3 construct_check.py model.derive.rq base.data.ttl full.data.ttl

Prints "ok" or what differs, and exits 1 when they differ."""
import re
import sys
from rdflib import Graph
from rdflib.compare import isomorphic, to_isomorphic, graph_diff

derive, base, full = sys.argv[1:4]
text = open(derive, encoding='utf-8').read()
prefixes = '\n'.join(l for l in text.splitlines() if l.startswith('PREFIX '))
blocks = re.findall(r'^# (?:Fully derived|Semi-derived): ([^\n]*)\n(CONSTRUCT \{.*?\n\})\n', text, re.S | re.M)
g = Graph()
g.parse(base, format='turtle')
for title, q in blocks:
    while True:
        before = len(g)
        for t in g.query(prefixes + '\n' + q):
            g.add(t)
        if 'reads itself' not in title or len(g) == before:
            break
want = Graph()
want.parse(full, format='turtle')
if isomorphic(g, want):
    print('ok')
    sys.exit(0)
both, only_got, only_want = graph_diff(to_isomorphic(g), to_isomorphic(want))
for s, p, o in list(only_got)[:10]:
    print('constructed, not in the graph:', s.n3(), p.n3(), o.n3())
for s, p, o in list(only_want)[:10]:
    print('in the graph, not constructed:', s.n3(), p.n3(), o.n3())
sys.exit(1)
