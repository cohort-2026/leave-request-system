import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { Building2, PlusIcon, Search } from 'lucide-react'
import { PageShell } from '../../../app/layouts/PageShell'
import { Alert } from '../../../shared/components'
import { roleLabel } from '../../../shared/types/session'
import { ApiError } from '../../../services/api'
import { Avatar, AvatarFallback } from '../../../components/ui/avatar'
import { Badge } from '../../../components/ui/badge'
import { Button } from '../../../components/ui/button'
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '../../../components/ui/empty'
import { Input } from '../../../components/ui/input'
import { Label } from '../../../components/ui/label'
import {
  createDepartment,
  listDepartments,
  updateDepartmentRoster,
  type Department,
} from '../departmentsApi'
import { listCompanyUsers, type PublicUser } from './usersApi'

type EditorMode = 'create' | { department: Department }

function getErrorMessage(error: unknown, fallback: string) {
  return error instanceof ApiError ? error.message : fallback
}

function getInitials(name: string, email: string): string {
  const source = name.trim() || email.trim()
  const parts = source.split(/\s+/).filter(Boolean)
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase()
  }
  return source.slice(0, 2).toUpperCase()
}

function memberCountLabel(count: number) {
  return count === 1 ? '1 person' : `${count} people`
}

function sortedIds(ids: Iterable<number>) {
  return [...ids].sort((a, b) => a - b).join(',')
}

export function DepartmentsPage() {
  const [departments, setDepartments] = useState<Department[]>([])
  const [people, setPeople] = useState<PublicUser[]>([])
  const [editor, setEditor] = useState<EditorMode | null>(null)
  const [departmentName, setDepartmentName] = useState('')
  const [managerId, setManagerId] = useState('')
  const [selectedMemberIds, setSelectedMemberIds] = useState<Set<number>>(
    () => new Set(),
  )
  const [peopleQuery, setPeopleQuery] = useState('')
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [savedMessage, setSavedMessage] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const editingDepartment =
    editor && typeof editor === 'object' ? editor.department : null
  const managers = useMemo(
    () => people.filter((person) => person.role === 'manager'),
    [people],
  )

  const membersByDepartment = useMemo(() => {
    const grouped = new Map<number, PublicUser[]>()
    for (const person of people) {
      if (person.departmentId === null) continue
      const current = grouped.get(person.departmentId) ?? []
      current.push(person)
      grouped.set(person.departmentId, current)
    }
    return grouped
  }, [people])

  const unassignedCount = people.filter(
    (person) => person.departmentId === null,
  ).length

  const filteredPeople = useMemo(() => {
    const query = peopleQuery.trim().toLowerCase()
    if (!query) return people
    return people.filter(
      (person) =>
        person.displayName.toLowerCase().includes(query) ||
        person.email.toLowerCase().includes(query) ||
        (person.departmentName ?? '').toLowerCase().includes(query),
    )
  }, [people, peopleQuery])

  const baselineMemberIds = useMemo(() => {
    if (!editingDepartment) return new Set<number>()
    return new Set(
      (membersByDepartment.get(editingDepartment.id) ?? []).map(
        (person) => person.id,
      ),
    )
  }, [editingDepartment, membersByDepartment])

  const isDirty = useMemo(() => {
    if (editor === 'create') {
      return (
        departmentName.trim().length > 0 ||
        managerId !== '' ||
        selectedMemberIds.size > 0
      )
    }
    if (!editingDepartment) return false
    const nextManager = managerId === '' ? null : Number(managerId)
    return (
      nextManager !== editingDepartment.managerId ||
      sortedIds(selectedMemberIds) !== sortedIds(baselineMemberIds)
    )
  }, [
    baselineMemberIds,
    departmentName,
    editingDepartment,
    editor,
    managerId,
    selectedMemberIds,
  ])

  useEffect(() => {
    let cancelled = false

    Promise.all([listDepartments(), listCompanyUsers()])
      .then(([loadedDepartments, users]) => {
        if (cancelled) return
        setDepartments(loadedDepartments)
        setPeople(users)
        if (loadedDepartments[0]) {
          applyEditor({ department: loadedDepartments[0] }, users)
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setLoadError(
            getErrorMessage(error, 'Could not load departments or people.'),
          )
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [])

  function applyEditor(next: EditorMode, users = people) {
    setSaveError(null)
    setPeopleQuery('')
    setEditor(next)
    if (next === 'create') {
      setDepartmentName('')
      setManagerId('')
      setSelectedMemberIds(new Set())
      return
    }

    const members = users.filter(
      (person) => person.departmentId === next.department.id,
    )
    setDepartmentName(next.department.name)
    setManagerId(
      next.department.managerId === null
        ? ''
        : String(next.department.managerId),
    )
    setSelectedMemberIds(new Set(members.map((person) => person.id)))
  }

  function toggleMember(personId: number, checked: boolean) {
    setSelectedMemberIds((current) => {
      const next = new Set(current)
      if (checked) {
        next.add(personId)
      } else {
        next.delete(personId)
      }
      return next
    })
    if (!checked && managerId === String(personId)) {
      setManagerId('')
    }
  }

  function handleManagerChange(value: string) {
    setManagerId(value)
    if (value) {
      setSelectedMemberIds((current) => new Set(current).add(Number(value)))
    }
  }

  function nextPeopleForDepartment(
    department: Department,
    memberIds: number[],
  ) {
    const memberSet = new Set(memberIds)
    return people.map((person) => {
      if (memberSet.has(person.id)) {
        return {
          ...person,
          departmentId: department.id,
          departmentName: department.name,
        }
      }
      if (person.departmentId === department.id) {
        return { ...person, departmentId: null, departmentName: null }
      }
      return person
    })
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSaving(true)
    setSaveError(null)
    setSavedMessage(null)

    const nextManagerId = managerId ? Number(managerId) : null
    const memberIds = [...selectedMemberIds]
    if (nextManagerId !== null && !memberIds.includes(nextManagerId)) {
      memberIds.push(nextManagerId)
    }

    try {
      if (editor === 'create') {
        const created = await createDepartment({
          name: departmentName,
          managerId: nextManagerId,
          memberIds,
        })
        setDepartments((current) =>
          [...current, created].sort((a, b) =>
            a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
          ),
        )
        const createdPeople = nextPeopleForDepartment(created, memberIds)
        setPeople(createdPeople)
        applyEditor({ department: created }, createdPeople)
        setSavedMessage(`${created.name} created.`)
      } else if (editingDepartment) {
        const updated = await updateDepartmentRoster(editingDepartment.id, {
          managerId: nextManagerId,
          memberIds,
        })
        setDepartments((current) =>
          current.map((department) =>
            department.id === updated.id ? updated : department,
          ),
        )
        const updatedPeople = nextPeopleForDepartment(updated, memberIds)
        setPeople(updatedPeople)
        applyEditor({ department: updated }, updatedPeople)
        setSavedMessage(`Saved ${updated.name}.`)
      }
    } catch (error: unknown) {
      setSaveError(
        getErrorMessage(
          error,
          editor === 'create'
            ? 'Could not create department.'
            : 'Could not update this department.',
        ),
      )
    } finally {
      setSaving(false)
    }
  }

  return (
    <PageShell title="Departments" eyebrow="Company admin">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <p className="m-0 max-w-2xl text-sm text-muted-foreground">
          Create a department, pick its manager, and tick the people who belong
          to it — without opening each profile.
        </p>
        <Button
          type="button"
          onClick={() => {
            setSavedMessage(null)
            applyEditor('create')
          }}
        >
          <PlusIcon aria-hidden="true" />
          Add department
        </Button>
      </div>

      {loadError ? <Alert tone="error">{loadError}</Alert> : null}
      {savedMessage ? <Alert tone="success">{savedMessage}</Alert> : null}

      {loading ? (
        <p className="text-sm text-muted-foreground">Loading departments…</p>
      ) : loadError ? null : (
        <div className="departments-page">
          <section
            className="overflow-hidden rounded-xl border border-border bg-card"
            aria-labelledby="department-list-heading"
          >
            <div className="border-b border-border px-4 py-3">
              <h2
                id="department-list-heading"
                className="m-0 text-sm font-semibold"
              >
                Departments
              </h2>
              <p className="m-0 mt-1 text-xs text-muted-foreground">
                {unassignedCount === 0
                  ? 'Everyone is in a department.'
                  : `${memberCountLabel(unassignedCount)} unassigned.`}
              </p>
            </div>
            {departments.length ? (
              <ul className="m-0 list-none p-0">
                {departments.map((department) => {
                  const count =
                    membersByDepartment.get(department.id)?.length ?? 0
                  const selected = editingDepartment?.id === department.id
                  return (
                    <li key={department.id} className="m-0">
                      <button
                        type="button"
                        data-slot="button"
                        className={`flex w-full flex-col items-start gap-0.5 border-0 border-b border-border px-4 py-3 text-left last:border-b-0 ${
                          selected
                            ? 'bg-accent text-accent-foreground'
                            : 'bg-transparent'
                        }`}
                        onClick={() => {
                          setSavedMessage(null)
                          applyEditor({ department })
                        }}
                      >
                        <span className="font-medium">{department.name}</span>
                        <span className="text-xs text-muted-foreground">
                          {department.managerName ?? 'No manager'} ·{' '}
                          {memberCountLabel(count)}
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            ) : (
              <Empty className="border-0 py-10">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <Building2 className="size-5" />
                  </EmptyMedia>
                  <EmptyTitle>No departments yet</EmptyTitle>
                  <EmptyDescription>
                    Add a department, then tick the people who should be in it.
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            )}
          </section>

          <section
            className="overflow-hidden rounded-xl border border-border bg-card"
            aria-labelledby="department-editor-heading"
          >
            {editor ? (
              <form className="flex flex-col gap-5 p-4" onSubmit={handleSubmit}>
                <div>
                  <h2
                    id="department-editor-heading"
                    className="m-0 text-base font-semibold"
                  >
                    {editor === 'create'
                      ? 'New department'
                      : editingDepartment?.name}
                  </h2>
                  <p className="m-0 mt-1 text-sm text-muted-foreground">
                    Choose a manager and the people in this department. Checking
                    someone already in another department moves them here.
                  </p>
                </div>

                {saveError ? <Alert tone="error">{saveError}</Alert> : null}

                {editor === 'create' ? (
                  <div className="grid gap-2">
                    <Label htmlFor="department-name">Department name</Label>
                    <Input
                      id="department-name"
                      name="departmentName"
                      value={departmentName}
                      maxLength={80}
                      required
                      autoFocus
                      disabled={saving}
                      onChange={(event) =>
                        setDepartmentName(event.target.value)
                      }
                    />
                  </div>
                ) : null}

                <div className="grid gap-2">
                  <Label htmlFor="department-manager">Department manager</Label>
                  <select
                    id="department-manager"
                    name="managerId"
                    data-slot="select"
                    className="h-9 w-full rounded-lg border border-input bg-background px-3 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50"
                    value={managerId}
                    disabled={saving}
                    onChange={(event) =>
                      handleManagerChange(event.target.value)
                    }
                  >
                    <option value="">Unassigned</option>
                    {managers.map((manager) => (
                      <option key={manager.id} value={manager.id}>
                        {manager.displayName}
                      </option>
                    ))}
                  </select>
                  {!managers.length ? (
                    <p className="m-0 text-sm text-muted-foreground">
                      Promote someone to manager on the People page before
                      assigning them here.
                    </p>
                  ) : (
                    <p className="m-0 text-sm text-muted-foreground">
                      This person reviews leave for the department.
                    </p>
                  )}
                </div>

                <div className="grid gap-3">
                  <div className="flex flex-wrap items-end justify-between gap-3">
                    <Label htmlFor="department-people-search">People</Label>
                    <span className="text-xs text-muted-foreground">
                      {memberCountLabel(selectedMemberIds.size)} selected
                    </span>
                  </div>
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      id="department-people-search"
                      type="search"
                      placeholder="Search name, email, department…"
                      value={peopleQuery}
                      disabled={saving}
                      onChange={(event) => setPeopleQuery(event.target.value)}
                      className="pl-9"
                    />
                  </div>
                  {filteredPeople.length ? (
                    <ul className="m-0 max-h-80 list-none overflow-y-auto rounded-lg border border-border p-0">
                      {filteredPeople.map((person) => {
                        const checked = selectedMemberIds.has(person.id)
                        const otherDepartment =
                          person.departmentId !== null &&
                          person.departmentId !== editingDepartment?.id
                            ? person.departmentName
                            : null
                        return (
                          <li
                            key={person.id}
                            className="m-0 border-b border-border last:border-b-0"
                          >
                            <label
                              className="check-row cursor-pointer px-3 py-2.5"
                              htmlFor={`department-person-${person.id}`}
                            >
                              <input
                                id={`department-person-${person.id}`}
                                type="checkbox"
                                checked={checked}
                                disabled={saving}
                                onChange={(event) =>
                                  toggleMember(person.id, event.target.checked)
                                }
                              />
                              <Avatar className="size-8 border border-border">
                                <AvatarFallback className="bg-muted text-xs font-medium">
                                  {getInitials(person.displayName, person.email)}
                                </AvatarFallback>
                              </Avatar>
                              <span className="min-w-0 flex-1">
                                <span className="block truncate font-medium">
                                  {person.displayName.trim() || person.email}
                                </span>
                                <span className="block truncate text-xs text-muted-foreground">
                                  {person.email}
                                  {otherDepartment
                                    ? ` · currently ${otherDepartment}`
                                    : ''}
                                </span>
                              </span>
                              <Badge variant="secondary">
                                {roleLabel[person.role] ?? person.role}
                              </Badge>
                            </label>
                          </li>
                        )
                      })}
                    </ul>
                  ) : (
                    <p className="m-0 text-sm text-muted-foreground">
                      {peopleQuery
                        ? 'No matching people.'
                        : 'No people in this company yet.'}
                    </p>
                  )}
                </div>

                <div className="flex justify-end gap-2 border-t border-border pt-4">
                  <Button type="submit" disabled={saving || !isDirty}>
                    {saving
                      ? 'Saving…'
                      : editor === 'create'
                        ? 'Create department'
                        : 'Save department'}
                  </Button>
                </div>
              </form>
            ) : (
              <Empty className="border-0 py-12">
                <EmptyHeader>
                  <EmptyTitle>Select a department</EmptyTitle>
                  <EmptyDescription>
                    Pick a department on the left, or add a new one.
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            )}
          </section>
        </div>
      )}
    </PageShell>
  )
}
