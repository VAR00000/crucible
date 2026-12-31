# Crucible

Crucible coordinates work on a target project and verifies each delivery against that project's requirements.

## Language

### Project knowledge

**Crucible ontology**:
The types of items and relationships allowed in a project knowledge graph. For example, a decision can motivate a rule.

**Area**:
A coherent responsibility within a project, such as Payments. An area can span several components and files.

**Project knowledge graph**:
The items and links Crucible reads from a specific revision of a project. For example, a link from a decision to PAY-003 tells you why that rule exists. Owners and agents use the same graph to understand the impact of a change.

**Knowledge node**:
An individually addressable item in the project knowledge graph, such as one invariant, glossary term, decision or theorem. A document can contain several nodes.

**Ownership**:
The project or area responsible for maintaining a concept.

**Applicability**:
The parts of a project affected by a concept, including those outside its owner.

**Execution scope**:
The conditions under which Crucible supplies or enforces a rule for an assignment.

**Canonical source**:
The single place where a project maintains a particular statement. References and generated excerpts take their meaning from that source.

**Documentation finding**:
A potential defect in project knowledge, together with the evidence a reviewer needs to investigate it.

**Knowledge identity**:
A stable, human-readable name for one knowledge node across moves and edits.

**Bounded context**:
An area of a project in which a term has one agreed meaning. Billing and Support may each define a different meaning of Customer.

**Supersession**:
A decision replacing an earlier decision as current guidance. The earlier decision still explains the reasoning behind past work.
