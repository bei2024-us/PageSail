# Attention at the memory boundary: accounting for an autoregressive decoder

## Abstract

Consider an editor that reads a technical manual and then answers a succession of short questions about it. Processing the manual once may be affordable while keeping twenty open conversations resident is not. We derive the storage required by a single session, distinguishing the number of similarity functions from the number of records that must survive between calls. A family of hypothetical decoders illustrates why a change that reduces storage by a factor of four need not produce a comparable change in response time. All numerical examples are design calculations, not hardware measurements.

## 1. A retrieval view of the layer

At position i the residual stream contains a representation of the prefix ending at i. Three learned linear maps assign different roles to that representation. A query describes a request for information; a key advertises a record to future requests; a value holds the message that will be delivered if the record is selected. Using a common vector for all three roles would couple the decision to route a message with its contents. In a manual, a section number may be an excellent address yet a poor representation of the procedure described there.

Stack tokens along rows. In one head Q has shape m by d_k, K has shape n by d_k, and V has shape n by d_v. The distinction between m and n matters even for self-attention. During initial processing both axes may span the full prompt. During incremental generation m can be one while n includes all earlier tokens. The resulting m by d_v matrix has a fixed width even as the searchable history grows.

### 1.1 Scaled dot-product attention

For an unmasked row the normalized operator is

$$\text{Attention}(Q,K,V)=\text{softmax}\left(\frac{QK^\top}{\sqrt{d_k}}\right)V$$

Why take a square root? Assume independent query and key vectors with independent, zero-mean, unit-variance coordinates. Each product q_j k_j has mean zero and second moment E[q_j²] E[k_j²] = 1. Cross terms vanish by independence, so the unscaled dot product has variance d_k. Dividing by the square root gives unit variance. Dividing by the width itself would drive the variance toward zero and initially favor a nearly uniform distribution over a fixed set of records.

The distinction matters for learning. For probability p_i the derivative with respect to logit j is p_i times the difference between the Kronecker delta and p_j. When one record takes nearly all the mass, derivatives for competing addresses become small. Stable subtraction of the row maximum prevents overflow in exponentiation; it does not undo this statistical saturation. A perfectly finite computation can still be difficult to optimize!

Learned features need not obey the independence argument. If q and k are independent centered vectors with covariance matrices A and B, expansion of the second moment gives trace(AB). Anisotropy can concentrate that trace in a few directions. At the same position even independence of the two vectors is questionable because both projections read the same residual stream. The calculation motivates a scale at initialization rather than a guarantee about entropy in a trained network.

### 1.2 Causality and empty rows

Before normalization, a causal mask assigns negative infinity to future positions. With a cached prefix of length p, local query i may read through absolute key p+i, counting from zero. A triangular mask aligned to the upper left of a rectangular score matrix instead hides most of the prefix. Test the second token of a two-token continuation against evaluation of the concatenated sequence; checking just an empty cache cannot expose the offset error.

Padding introduces a separate obligation. A masked query with no legal keys has no probability distribution. Subtracting a maximum of negative infinity can produce an undefined value that survives subsequent multiplication by zero. One remedy skips padded rows entirely, then scatters the valid outputs into a zero-initialized buffer. Loss masking alone is too late if invalid activations have already entered a reduction shared by multiple tokens.

## 2. Heads, groups and position

Multi-head attention (MHA) applies separate projections in parallel, concatenates the resulting messages and mixes the channels with an output projection. A single row within one head is a convex combination of its values. The final projection need not preserve positivity, so a composite head can represent a signed difference between messages. Interpreting a bright cell in a heat map as a positive contribution to a particular output logit skips both the value transformation and the downstream mixing.

### 2.1 Grouped query attention

In grouped query attention (GQA), several query heads share one key-value head. With 32 queries and eight groups, query indices 0 through 3 read group zero, indices 4 through 7 read group one, and so forth in a contiguous layout. Each query still computes its own scores. Multi-query attention (MQA) is the extreme case with just one shared record per position per layer. Converting a checkpoint by averaging keys may erase opposing directions; it is not an algebraic identity.

The implementation should broadcast a group logically. Physically copying its history into four separate buffers before the matrix product recreates much of the traffic the grouping was meant to remove. In a distributed layer, consider how groups map onto ranks. A single global group may need a replica on every worker; a larger group count divisible by the worker count can sometimes yield the same local memory footprint with greater modeling flexibility.

### 2.2 Rotary position embeddings

RoPE rotates each selected pair of channels by an angle proportional to token position. Write R(t) for the block diagonal rotation at t. Orthogonality and composition imply R(i) transpose times R(j) equals R(j-i). The inner product between rotated features therefore sees a relative phase even though the features were transformed independently. Distinct frequencies give short and long periods, much as two clock hands can disambiguate intervals that one hand alone would confuse.

A stored rotated key already incorporates its original position. Moving a memory page without changing logical positions is safe; rebasing a sliding window to position zero while keeping old rotations is not generally safe. Either keep a monotonically increasing position counter or transform the surviving keys consistently. Frequency schedules that depend on total length deserve a specific cache test because the same prefix may otherwise acquire different phases depending on when it was encoded.

## 3. KV Cache memory accounting

The KV Cache stores past keys and values for reuse during decoding. Queries need not persist because each new output row is driven by the current query alone. Count two arrays per layer, L layers, n_kv stored heads per layer, d_h elements per head, S resident positions and b bytes per element. For equal key and value widths the logical payload of one sequence is

$$M_{\text{KV}} = 2 \cdot L \cdot n_{\text{kv}} \cdot d_h \cdot S \cdot b$$

Take L = 32, n_kv = 8, d_h = 128 and b = 2. Each position adds 131072 bytes across the stack. At 8192 positions this is exactly one GiB, before allocator overhead. Adding a 256-token answer costs another 32 MiB. For unrelated requests sum their resident lengths; using the maximum length times the batch size describes a padded allocation, not necessarily the number of useful records.

### 3.1 Architecture ledger

The following synthetic scale labels denote depth and query width, not parameter counts. At S = 8192 and two bytes per scalar, each conventional KV head of width 128 costs four MiB per layer. For multi-head latent attention (MLA) assume a compressed vector plus a separate positional key of width 64. The last column counts both components once per layer. A dash means that a conventional stored head count would misrepresent the layout.

| Scale | Architecture | Layers | Query heads | KV heads | Latent width | Cache MiB |
|---|---|---:|---:|---:|---:|---:|
| Small | MHA | 16 | 16 | 16 | — | 1024 |
| Small | MQA | 16 | 16 | 1 | — | 64 |
| Small | GQA | 16 | 16 | 4 | — | 256 |
| Small | MLA | 16 | 16 | — | 192 | 64 |
| Medium | MHA | 32 | 32 | 32 | — | 4096 |
| Medium | MQA | 32 | 32 | 1 | — | 128 |
| Medium | GQA | 32 | 32 | 8 | — | 1024 |
| Medium | MLA | 32 | 32 | — | 448 | 256 |
| Large | MHA | 48 | 48 | 48 | — | 9216 |
| Large | MQA | 48 | 48 | 1 | — | 192 |
| Large | GQA | 48 | 48 | 8 | — | 1536 |
| Large | MLA | 48 | 48 | — | 512 | 432 |

A latent record changes the computation needed to obtain scores and messages. Depending on the factorization, a projection may be absorbed into the query map or applied after aggregation. Position-dependent rotations can obstruct that rearrangement. The table assumes no materialized history of expanded heads. A kernel that expands all records into a temporary workspace may have a much larger peak allocation than its persistent representation suggests.

## 4. Long-context bottlenecks

Prompt processing has many independent query rows. Exact dense causal attention visits S(S+1)/2 legal pairs per head. A tiled implementation can keep a local maximum, a normalizing sum and a weighted numerator for each row. When a tile raises the maximum, rescale both prior accumulators by the exponential of the old maximum minus the new one. This avoids writing an entire score matrix to slow memory while retaining the same mathematical normalization up to rounding.

Incremental generation presents a different shape. Reading a long history to produce one row offers little reuse unless queries share records or requests share a prefix. A useful lower bound divides compulsory bytes read by sustained bandwidth. It omits weight reads, communication, launch costs and interference. At a small batch the weights themselves can dominate; at a large batch the histories of independent users may dominate instead. A speedup predicted from cache bytes alone confuses these operating points.

Prefix sharing also changes the accounting unit. Suppose two continuations diverge in the middle of a partially filled page. Immutable complete pages can be referenced by both sequences. The tail needs copy-on-write protection before either continuation appends a token. Reusing a page requires agreement on model revision, adapter, token sequence, attention mask and position convention. Identical visible strings are insufficient when hidden system instructions or tokenization differ.

## 5. Limitations and a falsifiable measurement protocol

Hold the prompt tokens fixed and compare next-token logits from full recomputation with those from several prefix splits. Include a split just before a page boundary and a case with left padding. Record the maximum absolute difference, the identity of close competitors and the precision used for reductions. Exact string equality after sampling is a poor first diagnostic: a small numerical perturbation can redirect an otherwise valid continuation.

For performance, report time to first token separately from the distribution of subsequent inter-token gaps. Sweep prompt length at constant output length, then vary concurrency at constant aggregate prefix size. Record reserved memory alongside live payload and repeat after a burst of short sessions to expose fragmentation. Finally, ask questions whose evidence appears near the beginning, middle and end of the manual. Fitting more records establishes capacity; it says little about whether a model will use a distant exception to override a nearby but obsolete rule.
