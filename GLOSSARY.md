# Project Harness

A project tracking workspace that organizes hierarchical planning items over a pluggable **Source of Truth**.

## Language

**Work Item**:
A trackable unit of work in the hierarchy, of kind **Feature**, **PBI**, or **Task**, sharing unified fields (`title`, `description`, `assignee`, `status`, `team`, `iteration`, `priority`, `labels`).
_Avoid_: Issue, ticket, record (except when referring to a remote provider's native object)

**Feature**:
The top-level **Work Item** representing a cohesive capability that groups related **PBIs**.
_Avoid_: Epic, initiative

**PBI**:
A Product Backlog Item belonging to a **Feature** that describes deliverable user value and groups child **Tasks**.
_Avoid_: Story, backlog item

**Task**:
An executable **Work Item** that either belongs to a **PBI** or stands alone without a parent **PBI**, progressing through the Task Board stages (`todo`, `in_planning`, `implementation`, `ready_for_review`, `blocked`, `done`).
_Avoid_: Sub-task, card

**Source of Truth**:
The authoritative backend storing **Work Items**, comments, links, and **Field Options** (currently Local SQLite, Jira Cloud, or GitLab).
_Avoid_: Database, backend, provider

**Workflow Action**:
An operational command requested alongside a **Work Item** update that changes workflow state or relative order (such as executing a live status transition or reordering before/after a sibling) rather than persisting a **Work Item** field.
_Avoid_: Transient field, update flag

**Field Options**:
The set of valid choices for a **Work Item** field (`assignee`, `team`, `iteration`, `status`, `priority`, `labels`) offered by the active **Source of Truth**.
_Avoid_: Dropdown values, metadata

**Hierarchy Tree**:
The nested projection of **Features**, **PBIs**, child **Tasks**, standalone **Tasks**, and rollup metrics computed after applying **Work Item** filters.
_Avoid_: Workspace payload, tree response
