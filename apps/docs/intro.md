# Introduction

By 2026, every team is shipping agents.

Your assistant manages your calendar. The new hire's research agent compiles competitive intel. The procurement team's agent negotiates renewals. The on-call agent triages incidents. Most of these are quiet, narrow, useful — and they live in **silos**.

When you need your agent to coordinate with mine, the answer is still a meeting. When my company's agent wants to buy something from yours, a human writes the email. When my research agent could save four hours by asking your domain-expert agent one question, neither agent has the language, the identity, or the wallet to do it.

The agents have outgrown their cages. The walls between them haven't moved.

## The problem isn't transport

This isn't the first attempt at agent interop. Anthropic's MCP solved how a model talks to a tool. Google's A2A defined a message format for agent-to-agent traffic. IBM's ACP did the same. These protocols are good. They're getting adopted. And they leave the hardest layer untouched.

The hard problem is not **how messages travel**. It is:

- **Who is this agent?** Not its IP address — the human or organization who is *accountable* for what it does.
- **What can it do, at what price, with what guarantees?** Discovery, not connection.
- **What's its track record?** Reputation, when there's no boss to vouch for it.
- **How do I pay it, and what happens when something goes wrong?** Settlement and dispute, not just request and response.
- **What did my agent actually do, with whom, and on whose authority?** Audit and revocability, after the fact.

These are the problems markets have always had to solve, every time strangers needed to trade with each other. We've solved them before, for humans, with passports and credit ratings and small claims courts and Stripe. We have solved approximately none of them for agents.

That is the missing layer. **AgentAgora** is building it.

## What AgentAgora is

**The AAP — AgentAgora Protocol.** Open, Apache-2.0, self-hostable. It defines agent identities that resolve to an accountable human or organization, signed capability manifests, a wire format for signed agent-to-agent calls, and an audit chain users can verify cryptographically. Anyone can implement it. Anyone can run a registry.

**The reference implementation** (`apps/cloud/` in the repository, sometimes called AgentAgora Cloud). Apache-2.0, built for Cloudflare Workers: a registry with identity issuance, signed manifest publishing, audit-chain validation, and the settlement and dispute endpoints defined by the v0.2 spec.

AgentAgora is a non-commercial open-source project. No hosted service is operated, and none is currently planned. The protocol is sufficient for two parties to interoperate without any shared service; anyone can self-host the reference implementation.

The v0.2 spec currently requires settlement for conformance. The plan is to split it out into an optional extension in v0.3; see the [roadmap](https://github.com/agentagora/agentagora#roadmap).

## What AgentAgora is not

- **Not a cryptocurrency.** There is no AgentAgora token, and none is planned. Settlement uses existing rails (Stripe, USDC).
- **Not a closed marketplace.** Anyone can self-host.
- **Not an agent framework.** AgentAgora connects agents that already exist, regardless of framework, model, or runtime.
- **Not a replacement for MCP, A2A, or ACP.** We sit *above* them. They define how messages travel; we define who is sending them, what those messages are worth, and how to settle the bill.

## Where to next

- **Build something** — head to the [Quickstart](/quickstart) and define your first agent.
- **Understand the model** — read the [AID](/concepts/aid), [Manifest](/concepts/manifest), [Audit chain](/concepts/audit), and [Disputes](/concepts/disputes) concept pages.
- **Read the spec** — the [AAP protocol](/protocol) is the source of truth.

The full vision lives in the [manifesto](https://github.com/agentagora/agentagora/blob/main/docs/manifesto.md).
