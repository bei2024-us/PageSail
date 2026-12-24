# Where adaptation lives: a resource model for domain transfer

## Abstract

A research library wants a decoder to turn maintenance reports into structured incident records. Each department uses a different vocabulary but the same output schema. Should the library keep one model per department, attach small learned modules to a shared model, or learn a common instruction prefix? We separate the cost of acquiring a behavior from the cost of switching between behaviors. An analytical benchmark counts trainable state, quantization metadata and temporary workspaces separately. A proposed evaluation isolates schema compliance from the ability to recognize rare events.

## 1. Defining the adaptation problem

An incident record contains a component, a date, a failure mode and an evidence span. During training the model sees a source report followed by a serialized record. Only the answer tokens contribute directly to the objective. Prompt tokens still matter: gradients through the representation of a source sentence may change which component is copied into the answer. Treating a masked label as permission to discard all computation at that position would change the training problem.

A useful split holds out entire equipment families. A random split over reports can put the initial notice in training and a lightly revised follow-up in validation. A model that recognizes the case number then appears to generalize. Before discussing parameter counts we would group related reports, remove duplicated templates from the scoring spans and reserve a chronological slice for changes in reporting policy. These choices determine what an improvement can mean.

### 1.1 Parameter-efficient fine-tuning

Parameter-efficient fine-tuning (PEFT) adapts a model by training a small subset of parameters or adding compact trainable components. The backbone supplies reusable features. The budget can be measured as a fraction of trainable scalars, bytes per stored task, incremental training memory or additional work per generated token. Those quantities can rank two methods differently. In particular, a short learned prefix may have very few parameters and still consume attention capacity at every subsequent position.

## 2. A taxonomy by intervention point

### 2.1 Adapters in the residual stream

A bottleneck adapter projects a hidden vector to a narrow intermediate space, applies a nonlinearity and projects back to the residual width. A near-zero output path makes the starting function close to the original network. Serial insertion creates an extra dependency before the next layer can start; a parallel branch can overlap some computation if the implementation permits. Unlike a purely linear change of weights, the intervening nonlinearity generally prevents folding the branch into a single fixed matrix.

### 2.2 Prompt-Tuning and Prefix-Tuning

Prompt-Tuning learns continuous embeddings placed before the ordinary input. They need not correspond to any vocabulary entry. Their influence on deep layers passes through the same sequence of transformations as that of ordinary tokens. A deployment must reproduce the position convention used in training. Counting the virtual tokens in one implementation and silently dropping them from the position counter in another can alter every rotated feature in the prompt.

Prefix-Tuning can instead supply learned keys and values at multiple depths. A training network may generate these tensors from a smaller latent code and be discarded after materialization. Distinguish the size of that training network from the size of the deployed prefix. A prefix with p positions adds p addresses to each query even when the user asks a one-word question. In a service with many requests for one department, immutable prefix storage may be shared, but the attention work remains.

### 2.3 A boundary in terminology

LoRA is a specific PEFT method, not a synonym for PEFT. Its intervention is an additive change to a linear map. A learned input prompt provides a counterexample to the converse claim: it can be parameter efficient without introducing any low-rank weight update. QLoRA combines a quantized base with trainable low-rank branches. Quantizing a model for inference without training any task-specific state is a different operation altogether.

## 3. Low-rank geometry

Let the frozen map W_0 have m output rows and n input columns. Choose A with r rows and n columns and B with m rows and r columns. For column vectors the adapted transformation uses

$$W = W_0 + \Delta W = W_0 + \frac{\alpha}{r}BA$$

The branch has r(m+n) trainable scalars and rank at most r. Two factors need not identify a unique basis: inserting an invertible r by r matrix between them and its inverse on the other side preserves the product. Accordingly, comparing individual columns from independent runs is rarely informative. Compare the action of each update on the same held-out activations, or compare their dominant singular subspaces after forming the product in sufficient precision.

### 3.1 Initialization and gradient flow

For one example let g denote the upstream derivative with respect to the output and x the input. Ignoring the common scale, the derivative for B is g times the transpose of Ax. The derivative for A is the outer product of B transpose times g and x. With random A and zero B, the first forward pass reproduces the base map and the first gradient for A vanishes. This is expected. If both factors start at zero, neither receives a useful gradient from the task loss.

The scale alpha divided by r is also part of the experiment. Holding alpha fixed while increasing r changes both capacity and the multiplier seen by each path. Record initialization, dropout, scale and optimizer together. A comparison that changes all four may be useful as a recipe comparison, but it cannot isolate the effect of rank. With dropout on the input branch, equivalence to a merged matrix is an inference-time statement after stochastic masking is disabled.

### 3.2 Choosing target projections

For a fixed scalar budget a wide feed-forward projection consumes more state per rank than a square attention projection at the residual width. One can distribute a few directions across many layers or concentrate them near the output. In the incident example the former may change how aliases are linked across sentences; the latter may suffice to impose punctuation. Inspect error types before buying more rank. A perfectly formatted record can still name the wrong component.

## 4. Quantization as a separate ledger

### 4.1 NF4 representation

In a simplified NF4 block, divide weights by a positive scale such as the absolute maximum, map each normalized value to one of sixteen nonuniform reconstruction levels and pack two four-bit indices per byte. The levels allocate comparatively fine resolution to the dense central region of a roughly normal weight distribution. An all-zero block needs an explicit convention to avoid division by zero. An isolated outlier can enlarge the scale enough to coarsen the representation of every small neighbor.

The indices are storage, not the arithmetic type of the entire training graph. A kernel reconstructs suitable tiles for multiplication, commonly in a wider floating-point format. The base weights receive no optimizer update, but the derivative with respect to the input still depends on the reconstructed map. Replacing the backward pass through that map with an identity would train the earlier branches against a different function.

### 4.2 Double quantization

With 64 weights per block and a 32-bit scale, a first approximation costs 4 + 32/64 = 4.5 bits per weight. Double quantization compresses the block scales themselves. In an illustrative layout, each scale takes eight bits and a group of 256 scales shares one 32-bit secondary scale. Ignoring offsets, codebooks and partially filled groups, the new cost is 4 + 8/64 + 32/(64 × 256) = 4.126953125 bits per weight. The saving is about 0.373 bits, not another factor of four.

For seven billion stored weights that difference is about 326 million decimal bytes. Do not subtract it twice if the reported checkpoint size already includes packed metadata. Embedding tables, normalization constants and selected output layers may remain in a wider format. A loader that first constructs a full precision copy can exceed a device limit before the compact representation is ready. Measure the initialization peak separately from the peak during the first optimizer step.

## 5. Parameter and memory benchmark

The analytical benchmark below uses 32 layers and square maps of width 4096. QV selects two projections per layer; QKVO selects four. Each trainable scalar accounts for two bytes of weights, two of gradients, four of master weights and eight for two optimizer moments. State therefore costs 16 bytes per scalar. The export column retains only two-byte factors. Values exclude frozen weights, saved activations, allocator slack and communication buffers. One MiB is 1048576 bytes.

| Targets | Rank | Trainable scalars | Training state MiB | Export MiB |
|---|---:|---:|---:|---:|
| QV | 2 | 1048576 | 16 | 2 |
| QV | 4 | 2097152 | 32 | 4 |
| QV | 8 | 4194304 | 64 | 8 |
| QV | 16 | 8388608 | 128 | 16 |
| QV | 32 | 16777216 | 256 | 32 |
| QV | 64 | 33554432 | 512 | 64 |
| QKVO | 2 | 2097152 | 32 | 4 |
| QKVO | 4 | 4194304 | 64 | 8 |
| QKVO | 8 | 8388608 | 128 | 16 |
| QKVO | 16 | 16777216 | 256 | 32 |
| QKVO | 32 | 33554432 | 512 | 64 |
| QKVO | 64 | 67108864 | 1024 | 128 |

The equal-cost pair QV at rank 16 and QKVO at rank 8 is a useful controlled comparison. Both reserve 128 MiB for trainable state, yet the latter touches twice as many maps. If key and value widths shrink through head sharing, that equality generally disappears. Reconstruct the ledger from actual tensor shapes, including fused projections, before interpreting a nominal rank as a resource budget.

### 5.1 Why a small export can still run out of memory

Suppose an implementation retains one tensor of shape batch by length by width for every layer. With batch two, length 4096, width 4096 and two-byte elements, a single such tensor occupies 64 MiB. Keeping one per layer already consumes two GiB across the stack. Real graphs may save multiple intermediate tensors. Shortening padded sequences or recomputing activations can release more space than halving a modest rank. The price is a change in data packing or in computation, respectively.

## 6. LoRA limitations and failure analysis

LoRA can underperform full fine-tuning when the required update has high effective rank across many layers. Consider a new notation with hundreds of independent component codes and a tokenizer that splits each code into ambiguous fragments. If the embedding and output maps are fixed, spending the entire budget on attention may leave a systematic error unresolved. A dense update can modify those maps jointly. This is a hypothesis about an intervention, not a universal ranking of the methods.

A second failure mode is quantization error correlated with the task. A small branch may spend capacity compensating for a distorted base before it learns the reporting convention. Compare the same branch on a floating base and a reconstructed base, then evaluate both before training. If the gap is present at step zero, attributing it solely to optimization is misleading. Merging into a reconstructed matrix and quantizing again can introduce a third error; validate the exported artifact on fixed examples.

## 7. Evaluation design

Use three separate scores: valid records per report, exact component identity conditional on a valid record, and evidence overlap measured against the source. Also publish unconditional identity accuracy so that rejecting difficult inputs cannot inflate the conditional score. For reports without a failure event, require an explicit empty record. Sample paired differences by equipment family rather than by individual token, and reserve a second set of departments for checking whether a selected configuration transfers.

Finally, measure switching overhead under a mixed request stream. A merged model can be convenient for one department but expensive to replicate for many. A shared base with separate factors saves resident weight storage while requiring the scheduler to associate each request with the correct branch. Include an alternating pair of conflicting department policies in the test. A stale branch can produce plausible text with the wrong policy, an error that aggregate throughput and schema validity will both miss.
