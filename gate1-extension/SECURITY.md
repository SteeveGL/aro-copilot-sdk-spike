# Security policy

## Reporting a vulnerability

Please do not open a public issue for a suspected vulnerability. Use GitHub's
private vulnerability reporting for this repository when available. If it is
not available, contact the organization through its GitHub profile and provide
minimal reproduction details.

Do not include credentials, tokens, private repository content, or personal
data in an initial report. We will coordinate disclosure and remediation
through the private report channel.

## Scope

This repository currently contains planning documentation only. Security
reviews still apply to proposed boundaries for authentication, approvals, tool
permissions, audit data, and secret handling. No POC currently ships executable
security guarantees.

## Design requirements

Before implementation, the team must define:

- supported credential storage and rotation;
- least-privilege tool and repository scopes;
- approval binding to exact execution scope;
- audit redaction and retention;
- handling of prompt injection and untrusted tool output;
- cancellation and outcome-unknown behavior; and
- dependency and release provenance.
