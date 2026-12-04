import type { z } from 'zod';
import type { InvokeChannel, InvokeResponse, requestSchemas } from '@shared/ipc';

type Req<C extends InvokeChannel> = z.output<(typeof requestSchemas)[C]>;
export type Handlers = { [C in InvokeChannel]: (req: Req<C>) => InvokeResponse<C> | Promise<InvokeResponse<C>> };
