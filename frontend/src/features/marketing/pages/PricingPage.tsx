import { Link } from 'react-router-dom'
import { Badge } from '../../../components/ui/badge'
import { Button } from '../../../components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../../../components/ui/card'
import { paths } from '../../../shared/constants/paths'
import { PLANS, VAT_NOTE } from '../plans'

export function PricingPage() {
  return (
    <div className="mx-auto max-w-6xl px-5 py-14 sm:px-8 lg:py-20">
      <p className="text-sm font-medium text-primary">Pricing</p>
      <h1 className="mt-3 max-w-xl text-4xl font-semibold tracking-tight text-foreground sm:text-5xl">
        Monthly plans in South African Rand
      </h1>
      <p className="mt-4 max-w-xl text-base leading-7 text-muted-foreground">
        Starter is available now. Growth and Business are coming soon. Seat
        limits are the people in your company. The first month is due at signup.
      </p>
      <div className="mt-12 grid gap-4 sm:grid-cols-3">
        {PLANS.map((plan) => (
          <Card
            key={plan.id}
            className="bg-card py-6 ring-border"
          >
            <CardHeader className="gap-3">
              <div className="flex items-center justify-between gap-2">
                <CardTitle className="text-sm font-medium text-muted-foreground">
                  {plan.name}
                </CardTitle>
                {plan.comingSoon ? (
                  <Badge variant="secondary">Coming soon</Badge>
                ) : null}
              </div>
              <p className="text-4xl font-semibold tracking-tight text-foreground">
                {plan.priceLabel}
                <span className="ml-1 text-sm font-normal text-muted-foreground">
                  / month
                </span>
              </p>
              <CardDescription>
                Up to {plan.seatLimit} people
              </CardDescription>
            </CardHeader>
            <CardContent className="mt-auto">
              {plan.comingSoon ? (
                <Button className="h-10 w-full" disabled>
                  Coming soon
                </Button>
              ) : (
                <Button asChild className="h-10 w-full">
                  <Link to={`${paths.startCompany}?plan=${plan.id}`}>
                    Get started
                  </Link>
                </Button>
              )}
            </CardContent>
          </Card>
        ))}
      </div>
      <p className="mt-6 text-sm text-muted-foreground">{VAT_NOTE}</p>
    </div>
  )
}
