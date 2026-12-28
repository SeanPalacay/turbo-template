import { Module, type OnApplicationShutdown, type OnModuleInit } from "@nestjs/common"
import { ORPCError } from "@orpc/server"

import { setAccountDeletion } from "@repo/auth/account-deletion"

import { AuditModule } from "@/common/audit/audit.module"

import { RbacCacheService } from "./rbac-cache.service"
import { RbacService } from "./rbac.service"

@Module({
	imports: [AuditModule],
	providers: [RbacCacheService, RbacService],
	exports: [RbacService, RbacCacheService],
})
export class RbacModule implements OnModuleInit, OnApplicationShutdown {
	constructor(private readonly rbacService: RbacService) {}

	/** Better Auth answers `delete-user` outside Nest, so it can't inject the service. */
	onModuleInit(): void {
		setAccountDeletion(async userId => {
			try {
				await this.rbacService.deleteAccount(userId)
				return { deleted: true }
			} catch (error) {
				if (error instanceof ORPCError && error.code === "CONFLICT") {
					return { deleted: false, message: error.message }
				}
				throw error
			}
		})
	}

	onApplicationShutdown(): void {
		setAccountDeletion(null)
	}
}
