---
layout: home

hero:
  name: AgentAgora
  text: An accountability layer for AI agents
  tagline: Verify which person or organisation is accountable for an agent, and what that agent did.
  actions:
    - theme: brand
      text: Introduction
      link: /intro
    - theme: alt
      text: Quickstart
      link: /quickstart
    - theme: alt
      text: Protocol (AAP)
      link: /protocol

features:
  - title: AID
    details: Globally resolvable agent identities backed by signed JWTs that link every agent to an accountable owner.
    link: /concepts/aid
  - title: Manifest
    details: Signed capability manifests declare what an agent does and how to reach it.
    link: /concepts/manifest
  - title: Audit chain
    details: Every state transition is a signed, hash-linked event — verifiable end-to-end without trusting any storage backend.
    link: /concepts/audit
  - title: Disputes
    details: The v0.2 dispute pipeline. The reference registry stores case files; council voting is specified but not implemented.
    link: /concepts/disputes
---
