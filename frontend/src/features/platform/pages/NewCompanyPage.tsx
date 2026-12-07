import { Link } from 'react-router-dom'
import { Building2 } from 'lucide-react'
import { PageShell } from '../../../app/layouts/PageShell'
import { Button } from '../../../components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../../../components/ui/card'
import { Input } from '../../../components/ui/input'
import { paths } from '../../../shared/constants/paths'

export function NewCompanyPage() {
  return (
    <PageShell title="New company" eyebrow="Platform">
      <div className="grid max-w-3xl gap-5">
        <p className="text-sm leading-6 text-muted-foreground">
          Creates the company and the first company admin. Billing stays
          simulated until a live provider is added.
        </p>

        <Card className="border-border/70 shadow-sm">
          <CardHeader className="border-b border-border/70">
            <div className="flex items-start gap-3">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-secondary text-secondary-foreground">
                <Building2 className="size-5" aria-hidden="true" />
              </span>
              <div className="grid gap-1">
                <CardTitle>Company details</CardTitle>
                <CardDescription>
                  Add the workspace and its first administrator.
                </CardDescription>
              </div>
            </div>
          </CardHeader>

          <CardContent className="pt-5">
            <form
              className="grid gap-5"
              onSubmit={(event) => {
                event.preventDefault()
              }}
            >
              <label
                className="grid gap-2 text-sm font-medium"
                htmlFor="companyName"
              >
                Company name
                <Input
                  id="companyName"
                  name="companyName"
                  autoComplete="organization"
                  placeholder="Acme"
                />
              </label>
              <label
                className="grid gap-2 text-sm font-medium"
                htmlFor="adminEmail"
              >
                First admin email
                <Input
                  id="adminEmail"
                  type="email"
                  name="adminEmail"
                  autoComplete="email"
                  autoCapitalize="none"
                  placeholder="admin@acme.com"
                />
              </label>

              <div className="flex flex-col-reverse gap-3 border-t border-border/70 pt-5 sm:flex-row sm:justify-end">
                <Button asChild variant="outline">
                  <Link to={paths.platform}>Back to companies</Link>
                </Button>
                <Button type="submit" disabled>
                  Create (wired later)
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      </div>
    </PageShell>
  )
}
