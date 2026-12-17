# DK Code Lab: spin-offs, comments and community features

> Section 8's open questions are all answered in DECISIONS.md, which wins where the two differ.

## 1. Core philosophy

DK Code Lab should be a programming community, not just a place to store source code.

The programs are the center of the community.

Users should be able to:

- Discover programs other people have made.
- Open and interact with those programs.
- Comment on programs and discuss them with their creators.
- Make their own versions of existing programs.
- Discover other people's versions of the same program.
- Give programs votes and recognition.

The intention is to recreate and improve upon the collaborative, creative side of Khan Academy's programming community.

This is not intended to become a generic social network. Community features should revolve around programming projects.

## 2. Spin-offs

Spin-offs are one of the most important features.

A spin-off is a new, independent program created from an existing program.

For example:

1. Alice publishes a ProcessingJS game.
2. Bob discovers Alice's game.
3. Bob clicks Spin-off.
4. DK Code Lab creates a new project for Bob using Alice's source as its starting point.
5. Bob modifies the code and publishes his version.
6. Other users can discover Bob's version and make their own spin-offs.

### Important behavior

A spin-off must be a separate project.

Changes to the original must not automatically change the spin-off, and changes to the spin-off must not modify the original.

The relationship between projects must be retained.

Each spin-off should preserve:

- Its own unique project ID.
- Its own author.
- Its own source code.
- Its own title and description.
- A reference to the original project it came from.

The original project should retain its identity and ownership.

### Attribution

A spin-off must visibly credit the project it came from.

For example: "Spin-off of [Original Program] by [Original Creator]"

Users should be able to click through to the original project.

This attribution should remain available throughout the spin-off's lineage.

### Spin-off chains

Spin-offs can themselves have spin-offs.

```
Alice's Original Game
    |
    +-- Bob's Modified Game
    |       |
    |       +-- Charlie's Version
    |       |
    |       +-- David's Version
    |
    +-- Eve's Version
            |
            +-- Frank's Version
```

The platform should preserve this ancestry rather than flattening everything into unrelated projects.

A project's immediate parent and its original ancestor should be distinguishable.

### Project discovery

Users should be able to discover spin-offs as normal programs, while also being able to identify that they are spin-offs.

It should be possible to navigate between an original project and the projects derived from it.

A project page should eventually have a way to explore its spin-off family.

Do not make spin-offs merely copies that lose all connection to the source project.

## 3. Comments

Programs should have their own comment sections.

Comments are intended to let users:

- Give creators feedback.
- Ask questions about how a program works.
- Suggest improvements.
- Discuss interesting implementation details.
- Share reactions to a project.
- Help people learn from one another.

The discussion should be attached to the program, rather than being a completely separate forum post.

For example, someone viewing a game could ask how its procedural generation works, and the creator or another programmer could answer.

### Comment identity

Comments should be associated with existing D&K accounts.

A comment should retain:

- Its author account ID.
- Its displayed username.
- Its content.
- Its creation timestamp.
- Its associated project.

Use stable account IDs rather than usernames as the identity reference, because D&K usernames can change.

### Moderation

Comments are user-generated content and need moderation.

Users should have a way to report inappropriate comments.

The server must validate comment submission, enforce reasonable length and rate limits, and check permissions.

Moderation should integrate with the existing D&K administration and reporting system, but comment reports should not be confused with reports about the program itself.

The existing D&K temporary and permanent account enforcement should also apply to Code Lab.

## 4. Program voting

DK Code Lab already has three confirmed discovery categories:

- Recent
- Votes
- Hot

Voting should be attached to individual programs.

A vote should be associated with the voter's D&K account ID and the program ID.

The backend must enforce one active vote per account per program.

Do not trust a vote count supplied by the browser.

The Votes discovery category should use the server's actual vote data.

The precise Hot ranking formula has not been finalized.

## 5. Relationship between the features

These systems should work together.

A user discovers a project in Recent, Votes or Hot.

They open the project and can:

- Run the program.
- Read its description and see its creator.
- Vote for it.
- Leave a comment.
- Make a spin-off.

A user viewing a spin-off can:

- See that it came from another project.
- Visit its parent project.
- Explore the original creator's work.
- Make another spin-off from the new version.
- Comment on the spin-off independently.

Comments and votes belong to the individual project, not automatically to every project in its ancestry.

For example, voting for Bob's spin-off should not automatically vote for Alice's original program.

Likewise, comments on Bob's version should not silently appear on Alice's original.

## 6. Suggested project data relationships

A starting conceptual model:

Programs

```
{
    id,
    authorId,
    title,
    description,
    language,
    files,
    createdAt,
    updatedAt,
    publishedAt,
    parentProgramId,
    status
}
```

`parentProgramId` is null for an original project and contains the immediate source project's ID for a spin-off.

The immediate parent reference makes it possible to build an ancestry tree.

An original ancestor can be obtained by following parent references.

Comments

```
{
    id,
    programId,
    authorId,
    content,
    createdAt,
    updatedAt,
    status
}
```

Votes

```
{
    programId,
    userId,
    createdAt
}
```

Enforce uniqueness for `(programId, userId)`.

These are proposed schemas, not existing D&K database structures.

## 7. Important product boundaries

Do not assume that DK Code Lab needs every feature of a large social network.

The confirmed direction is programming-centered.

Do not independently add:

- Private messaging.
- Followers and following.
- General-purpose social posts.
- A separate user profile/account system.
- A generic discussion forum unrelated to projects.

Keep the focus on discovering, creating, remixing and discussing programs.

## 8. Decisions that still need to be made

(All answered since: see DECISIONS.md.)

- Whether comments support threaded replies or are initially flat.
- Whether users can edit or delete their comments.
- Whether comments can receive likes or votes.
- Whether project owners can pin or lock comments.
- Whether spin-offs can be made from unpublished projects.
- Whether project owners can disable spin-offs.
- Whether authors can delete or unpublish projects that already have descendants.
- Whether a project page displays all descendants or only direct spin-offs.

## 9. Overall intended experience

The key idea is that a program should not be the end of someone's creative process.

Someone makes a game. Someone else learns from it. Another person changes it. Someone asks how a particular effect works. Another person creates a completely different version.

The original creator can see how their work inspired other people.

DK Code Lab should make programming collaborative and iterative: create something, share it, learn from it, and build on it.
