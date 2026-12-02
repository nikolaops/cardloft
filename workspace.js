"use strict";

const idPattern = /^[A-Za-z0-9_-]{1,128}$/;
const colorPattern = /^#[0-9a-f]{6}$/i;
const dayPattern = /^\d{4}-\d{2}-\d{2}$/;

function initialWorkspace() {
  return {
    version: 2,
    projects: [{
      id: "team",
      name: "Team Project",
      emoji: "",
      color: "#3b82f6",
      nextTicketNumber: 1,
      columns: [
        { id: "todo", name: "To Do", color: "#64748b" },
        { id: "in-progress", name: "In Progress", color: "#3b82f6" },
        { id: "review", name: "Review", color: "#8b5cf6" },
        { id: "blocked", name: "Blocked", color: "#ef4444" },
        { id: "done", name: "Done", color: "#22c55e" }
      ],
      labels: [], notes: [], sprints: [], tickets: []
    }]
  };
}

function cleanWorkspace(value, previous, member, members) {
  const error = field => {
    throw new Error(`Invalid workspace field: ${field}`);
  };
  const string = (input, field, max) =>
    typeof input === "string" && input.length <= max ? input : error(field);
  const id = (input, field) => idPattern.test(string(input, field, 128)) ? input : error(field);
  const color = (input, field) => colorPattern.test(string(input, field, 7)) ? input : error(field);
  const number = (input, field) =>
    Number.isSafeInteger(input) && input > 0 && input < Number.MAX_SAFE_INTEGER ? input : error(field);
  const date = (input, field) =>
    typeof input === "string" && input.length <= 40 &&
    Number.isFinite(Date.parse(input.length === 10 ? `${input}T12:00:00` : input)) ? input : error(field);
  const day = (input, field) => input === "" || (dayPattern.test(string(input, field, 10))
    && Number.isFinite(Date.parse(input))) ? input : error(field);
  const list = (input, field, max, map) =>
    Array.isArray(input) && input.length <= max ? input.map(map) : error(field);
  const records = (input, field, max, map) => {
    const items = list(input, field, max, entry => {
      if (!entry || typeof entry !== "object") error(field);
      return { id: id(entry.id, field), ...map(entry) };
    });
    if (new Set(items.map(item => item.id)).size !== items.length) error(field);
    return items;
  };
  const recordsById = items => new Map(items.map(item => [item.id, item]));
  const priorProjects = recordsById(previous.projects);
  const team = recordsById(members);

  const projects = records(value?.projects, "projects", 250, project => {
    const priorTickets = recordsById(priorProjects.get(project.id)?.tickets || []);
    const label = entry => ({ name: string(entry.name, "label name", 500), color: color(entry.color, "color") });
    const columns = records(project.columns, "columns", 250, label);
    const labels = records(project.labels, "labels", 250, label);
    const sprints = records(project.sprints, "sprints", 1000, sprint => ({
      name: string(sprint.name, "sprint name", 500),
      goal: string(sprint.goal || "", "sprint goal", 10000),
      startDate: day(sprint.startDate || "", "sprint start"),
      endDate: day(sprint.endDate || "", "sprint end"),
      active: sprint.active === true
    }));
    const notes = records(project.notes, "notes", 5000, note => ({
      title: string(note.title, "note title", 1000),
      body: string(note.body, "note body", 150000),
      color: color(note.color, "note color"),
      createdAt: date(note.createdAt, "note creation date"),
      updatedAt: date(note.updatedAt, "note update date")
    }));
    const columnIds = recordsById(columns);
    const sprintIds = recordsById(sprints);
    const labelIds = recordsById(labels);
    if (!columns.length) error("columns");

    const tickets = records(project.tickets, "tickets", 10000, ticket => {
      const prior = priorTickets.get(ticket.id);
      const assigneeId = ticket.assigneeId == null ? null : id(ticket.assigneeId, "assignee");
      if (assigneeId && assigneeId !== prior?.assigneeId && !team.get(assigneeId)?.active) error("assignee");
      if (!columnIds.has(ticket.columnId)) error("ticket status");
      if (ticket.sprintId != null && !sprintIds.has(ticket.sprintId)) error("ticket sprint");
      if (!["low", "medium", "high", "urgent"].includes(ticket.priority)) error("ticket priority");
      const selectedLabels = list(ticket.labelIds, "ticket labels", 250, labelId =>
        labelIds.has(labelId) ? labelId : error("ticket label"));
      const priorComments = recordsById(prior?.comments || []);
      const comments = records(ticket.comments, "comments", 10000, comment => {
        const existing = priorComments.get(comment.id);
        return existing || {
          body: string(comment.body, "comment body", 20000),
          createdAt: date(comment.createdAt, "comment date"),
          authorId: member.id
        };
      });

      return {
        number: number(ticket.number, "ticket number"),
        title: string(ticket.title, "ticket title", 1000),
        description: string(ticket.description, "ticket description", 150000),
        notes: string(ticket.notes, "ticket notes", 150000),
        columnId: ticket.columnId,
        sprintId: ticket.sprintId ?? null,
        labelIds: [...new Set(selectedLabels)],
        priority: ticket.priority,
        assigneeId,
        comments,
        createdAt: date(ticket.createdAt, "ticket creation date"),
        updatedAt: date(ticket.updatedAt, "ticket update date")
      };
    });
    const numbers = new Set(tickets.map(ticket => ticket.number));
    const nextTicketNumber = number(project.nextTicketNumber, "next ticket number");
    if (numbers.size !== tickets.length || tickets.some(ticket => ticket.number >= nextTicketNumber)) {
      error("ticket numbering");
    }
    return {
      name: string(project.name, "project name", 500),
      emoji: string(project.emoji || "", "project emoji", 64),
      color: color(project.color, "project color"),
      nextTicketNumber,
      columns, labels, sprints, notes, tickets
    };
  });
  if (!projects.length) error("projects");

  return { version: 2, projects };
}

module.exports = { initialWorkspace, cleanWorkspace, idPattern };
