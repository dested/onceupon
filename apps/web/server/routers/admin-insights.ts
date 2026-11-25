import { router, adminProcedure } from '../trpc'
import { funnel, funnelInput } from '../admin/funnel'
import { acquisition, acquisitionInput, setAdLabel, setAdLabelInput } from '../admin/acquisition'
import { errors, errorsInput } from '../admin/errors'
import { rightNow } from '../admin/now'

/**
 * Funnel, Acquisition, Errors and the Overview "right now" strip (owner: the admin-insights agent).
 * Reads: server/admin/{funnel,acquisition,errors,now}.ts, server/admin/stages.ts.
 */
export const adminInsightsRouter = router({
  funnel: adminProcedure.input(funnelInput).query(({ input }) => funnel(input)),
  acquisition: adminProcedure.input(acquisitionInput).query(({ input }) => acquisition(input)),
  /** Typed name and spend for one Apple Ads campaign, ad group or keyword (audited). */
  setAdLabel: adminProcedure
    .input(setAdLabelInput)
    .mutation(({ input, ctx }) => setAdLabel(input, ctx.session.user.email)),
  errors: adminProcedure.input(errorsInput).query(({ input }) => errors(input)),
  now: adminProcedure.query(() => rightNow()),
})
