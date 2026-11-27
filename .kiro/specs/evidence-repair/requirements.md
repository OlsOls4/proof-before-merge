# Evidence repair requirements
- R1. Show exact added and removed declared checks even when the run comparison cannot return a verdict. Do not imply comparable runtimes.
- R2. On like-for-like runs, let a reviewer select an actionable check and open exactly its reviewed text in an unsent native Kiro Crew draft.
- R3. Accept a local targeted rerun only for the exact candidate commit and matching declared toolchain. Reject unknown, duplicate and ineligible IDs as a whole.
- R4. Preserve the original runs. Show what was newly observed and what still lacks evidence. No merge verdict, background jobs, uploads or automatic model messages.
- R5. Demonstrate a deliberately omitted check using actual test processes, and label the omission as controlled.