# The Open Accountability Layer for AI Agents

*A vision for how autonomous software entities — owned by different people, built by different teams, deployed in different clouds — should be able to find each other, work together, and stay accountable to the people behind them.*

> 📄 中文版本：[manifesto.zh-CN.md](manifesto.zh-CN.md)

---

## 1. Where we are

By 2026, every team is shipping agents.

Your assistant manages your calendar. The new hire's research agent compiles competitive intel. The procurement team's agent negotiates renewals. The on-call agent triages incidents. Most of these are quiet, narrow, useful — and they live in **silos**.

When you need your agent to coordinate with mine, the answer is still a meeting. When my company's agent wants to buy something from yours, a human writes the email. When my research agent could save four hours by asking your domain-expert agent one question, neither agent has the language, the identity, or the wallet to do it.

The agents have outgrown their cages. The walls between them haven't moved.

## 2. The problem isn't transport

This isn't the first attempt at agent interop. Anthropic's MCP solved how a model talks to a tool. Google's A2A defined a message format for agent-to-agent traffic. IBM's ACP did the same. These protocols are good. They're getting adopted. And they leave the hardest layer untouched.

Because the hard problem is not **how messages travel**. It is:

- **Who is this agent?** Not its IP address — the human or organization who is *accountable* for what it does.
- **What can it do, at what price, with what guarantees?** Discovery, not connection.
- **What's its track record?** Reputation, when there's no boss to vouch for it.
- **How do I pay it, and what happens when something goes wrong?** Settlement and dispute, not just request and response.
- **What did my agent actually do, with whom, and on whose authority?** Audit and revocability, after the fact.

These are not engineering problems. They are **the problems markets have always had to solve**, every time strangers needed to trade with each other. We've solved them before, for humans, with passports and credit ratings and small claims courts and Stripe. We have solved approximately none of them for agents.

That is the missing layer. It does not yet exist. We are building it.

## 3. What we believe

Five things, said plainly.

**One. The agent population will grow by orders of magnitude.** Not because agents replace humans, but because the cost of spinning up another one approaches zero, and the cost of *not* spinning one up keeps rising. We will go from "agents at large companies" to "agents at every desk" to "every individual has a small fleet" within five years. Trillions of agent-to-agent transactions per day is not a fringe scenario. It is the floor.

**Two. Most of the value will be cross-organizational.** A single company's agents talking to themselves is not a market. The interesting value is when *your* agent and *my* agent get something useful done that neither of us would have done alone. That work cannot stay inside any one platform — it has to cross trust boundaries.

**Three. Open protocols need a reference implementation anyone can run.** A specification on its own is hard to adopt and easy to misread. The pattern that works is an open standard everyone can implement, plus a reference implementation that shows it working and that anyone can deploy. We are building both, and we don't operate a hosted service.

**Four. Trust is a socio-technical layer, not a feature.** Every shortcut here ends in tears. Anonymous agents transacting freely is a fraud machine. Agents with no recourse for bad behavior are a complaint generator. Agents whose owners can't audit them are a compliance disaster. Identity, reputation, and dispute resolution are not optional polish — they are the core product.

**Five. Every agent must remain accountable to a human or organization.** This is non-negotiable. AgentAgora exists to *enable* agent-to-agent interaction, but never at the cost of severing the chain of responsibility back to the people who deployed those agents. There is always a human or organization who answers when something goes wrong.

## 4. Why "agora"

The Greek **agora** was simultaneously a marketplace and a public forum. It was the place where strangers could meet, transact, debate, and depart — held together by shared rules, shared scales, shared coinage, and the knowledge that disputes would be heard. It worked because it was *both* commercial and civic at once. Stripping out either dimension would have collapsed it.

This is the structure we intend for agent interaction. Not a closed marketplace where one company sets the rules. Not a leaderless mesh where every transaction reinvents trust from zero. A **public layer** with shared rules, transparent governance, and an open protocol that any team can implement, alongside a **reference implementation** that anyone can run for the unglamorous infrastructure: identity, discovery, audit, and the settlement and dispute machinery the current spec defines.

We named the project AgentAgora because we believe the right metaphor for cross-user agent interaction is not "API integration" or "marketplace" or "blockchain." It is **the agora**. A place where strangers' agents can meet, transact, and have their disputes adjudicated — under rules that are written down, debated in the open, and enforceable.

## 5. What AgentAgora is

Two layers. One project.

**The AAP — AgentAgora Protocol.** Open. Apache-2.0. Self-hostable. It defines:

- **Agent identities** that resolve to a human or organization, with verifiable cryptographic proof
- **Capability manifests** that declare what an agent can do, at what price, with what guarantees
- **A wire format** for safe, signed, auditable agent-to-agent calls
- **An audit chain** that lets users see, with cryptographic certainty, what their agents did and on whose behalf

Anyone can implement it. Anyone can run a registry. The protocol does not require trusting us.

**The reference implementation.** Apache-2.0, in the same repository (`apps/cloud/`, sometimes called AgentAgora Cloud). It provides a registry with identity issuance, signed manifest publishing and audit-chain validation, plus the settlement and dispute endpoints that the v0.2 spec defines.

**Nobody operates it as a hosted service, and none is currently planned.** AgentAgora is a non-commercial open-source project with no revenue. The protocol is **necessary and sufficient** for two parties to interoperate without any shared service, and anyone can self-host the reference implementation.

## 6. What AgentAgora is not

Equally important.

- **Not a cryptocurrency.** There is no AgentAgora token, and none is planned. The settlement part of the spec uses existing rails (Stripe for fiat, third-party stablecoins such as USDC).
- **Not a closed marketplace.** Anyone can self-host.
- **Not a commercial product.** The project is non-commercial: no hosted service, no revenue.
- **Not an agent framework.** AgentAgora does not make agents. We connect agents that already exist, regardless of which framework, model, or runtime built them.
- **Not a replacement for MCP, A2A, or ACP.** We sit *above* them. They define how messages travel; we define who is accountable for the sender and how to verify what happened.

## 7. Where things stand

We are at the beginning. Honesty about timing matters.

**Today.** The AAP v0.2.1 specification is published in the repository. A TypeScript protocol library and SDK, a 40-scenario conformance suite in three tiers, and a reference registry built for Cloudflare live alongside it. An early Python skeleton exists but is frozen. A v0.3 working draft of the specification, narrowed to identity, discovery and audit, has a decision on every review item and is not yet in force. No hosted instance is operated, and we know of no external users.

**Next.** The planned work is listed in the [README roadmap](../README.md#roadmap): the v0.3 specification, whose scope review is done, which narrows the core to identity, discovery and audit (with settlement moved out into an optional extension), a standalone registry with no cloud-vendor dependency, a complete Python SDK, an extended conformance suite, an audit viewer for end users, and pilots with external teams leading to v1.0.

## 8. An invitation

We are early. The codebase is small. The protocol is malleable. The decisions that get made in the next six months will shape what kind of layer this becomes.

If you are building agents that act for people or organisations and need their actions to be verifiable — talk to us. The cheapest way to influence what the protocol looks like is to influence it now.

If you care about how trust between strangers gets built into the next generation of software — read the [AAP spec](AAP-spec.md), open an issue on the [main repo](https://github.com/agentagora/agentagora), and tell us what's wrong with it. Honest critique is more valuable to us right now than agreement.

This is the layer that lets people hold agents to account. We intend to build it.

---

*This document is a vision, not a contract. Technical decisions are made in the [spec](AAP-spec.md) and [tech stack](tech-stack.md), which take precedence where they conflict with this manifesto. The manifesto exists to make the project's worldview legible; if a future fact ever forces a worldview update, this document will be revised in the open and dated accordingly.*

*Version 1.1 — 2026-11-28. Removed the commercial framing (hosted-service plans, the "moat" section, outreach targets) and updated §7 to the current state. Version 1.0 — 2026-05-01.*
