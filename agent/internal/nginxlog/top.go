// SPDX-License-Identifier: AGPL-3.0-only

package nginxlog

import (
	"hash/fnv"
	"math"
	"math/bits"
	"sort"
)

// Other is the key everything past a cap is summed under.
const Other = "other"

// topSet keeps at most cap keys. A new key gets a place while there is room; past the
// cap it is counted as a candidate (bounded, space-saving), and rerank swaps a candidate
// in when it outgrew the smallest kept key over the last window. Kept keys' series are
// continuous; an evicted key's series ends and its later lines go to "other".
type topSet struct {
	cap  int
	in   map[string]float64 // window counts of kept keys
	cand map[string]float64 // window counts of candidates (at most 4 × cap)
}

func newTop(n int) *topSet {
	return &topSet{cap: n, in: map[string]float64{}, cand: map[string]float64{}}
}

// key returns k when kept (admitting it while there is room), else Other.
func (t *topSet) key(k string, w float64) string {
	if _, ok := t.in[k]; ok {
		t.in[k] += w
		return k
	}
	if len(t.in) < t.cap {
		t.in[cloneStr(k)] = w
		return k
	}
	if c, ok := t.cand[k]; ok {
		t.cand[k] = c + w
	} else if len(t.cand) < 4*t.cap {
		t.cand[cloneStr(k)] = w
	} else {
		// Space-saving: the smallest candidate makes room and passes on its count.
		mk, mv := "", math.MaxFloat64
		for ck, cv := range t.cand {
			if cv < mv {
				mk, mv = ck, cv
			}
		}
		delete(t.cand, mk)
		t.cand[cloneStr(k)] = mv + w
	}
	return Other
}

// has reports whether k is kept.
func (t *topSet) has(k string) bool { _, ok := t.in[k]; return ok }

// rerank swaps in candidates that outgrew kept keys by a fifth, returns the evicted
// keys, and starts a new window.
func (t *topSet) rerank() (evicted []string) {
	type kv struct {
		k string
		v float64
	}
	var cands []kv
	for k, v := range t.cand {
		cands = append(cands, kv{k, v})
	}
	sort.Slice(cands, func(i, j int) bool { return cands[i].v > cands[j].v })
	var kept []kv
	for k, v := range t.in {
		kept = append(kept, kv{k, v})
	}
	sort.Slice(kept, func(i, j int) bool { return kept[i].v < kept[j].v })
	for i := 0; i < len(cands) && i < len(kept); i++ {
		if cands[i].v <= kept[i].v*1.2 || cands[i].v < 2 {
			break
		}
		delete(t.in, kept[i].k)
		evicted = append(evicted, kept[i].k)
		t.in[cands[i].k] = 0
	}
	for k := range t.in {
		t.in[k] = 0
	}
	t.cand = map[string]float64{}
	return evicted
}

func cloneStr(s string) string { return string([]byte(s)) }

// hll counts distinct values (client addresses) with about 3 % error in 1 KiB.
type hll struct{ reg [1024]uint8 }

func (h *hll) add(s string) {
	f := fnv.New64a()
	_, _ = f.Write([]byte(s))
	x := f.Sum64()
	// fnv's low bits mix poorly on short inputs: fold the top in.
	x ^= x >> 29
	x *= 0xbf58476d1ce4e5b9
	x ^= x >> 32
	idx := x >> 54
	rest := x<<10 | 1<<9
	rank := uint8(bits.LeadingZeros64(rest)) + 1 //nolint:gosec // at most 64
	if rank > h.reg[idx] {
		h.reg[idx] = rank
	}
}

func (h *hll) count() float64 {
	const m = 1024.0
	sum, zeros := 0.0, 0
	for _, r := range h.reg {
		sum += math.Pow(2, -float64(r))
		if r == 0 {
			zeros++
		}
	}
	est := 0.7213 / (1 + 1.079/m) * m * m / sum
	if est <= 2.5*m && zeros > 0 {
		est = m * math.Log(m/float64(zeros))
	}
	return math.Round(est)
}

// sketch is one interval's latency distribution: log buckets of 10 % from 0.1 ms to
// 20 min, for p50/p95/p99 of URL patterns and upstream servers (ADR-251: per 15 s).
type sketch struct {
	n float64
	b map[int16]float64
}

const sketchBase = 1.1

func (s *sketch) add(v, w float64) {
	if s.b == nil {
		s.b = map[int16]float64{}
	}
	i := int16(0)
	if v > 0.0001 {
		i = int16(math.Ceil(math.Log(v/0.0001) / math.Log(sketchBase)))
	}
	s.b[i] += w
	s.n += w
}

func (s *sketch) quantile(q float64) float64 {
	if s.n == 0 {
		return math.NaN()
	}
	keys := make([]int, 0, len(s.b))
	for k := range s.b {
		keys = append(keys, int(k))
	}
	sort.Ints(keys)
	want := q * s.n
	acc := 0.0
	for _, k := range keys {
		acc += s.b[int16(k)] //nolint:gosec // keys came from int16
		if acc >= want {
			if k == 0 {
				return 0.0001
			}
			return 0.0001 * math.Pow(sketchBase, float64(k))
		}
	}
	return 0.0001 * math.Pow(sketchBase, float64(keys[len(keys)-1]))
}
