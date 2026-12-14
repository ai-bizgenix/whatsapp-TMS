import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import { CoreService } from '../core/core.service';
import { CompanyService } from './company.service';

@Controller('companies')
export class CompanyController {
  constructor(
    private readonly core: CoreService,
    private readonly companies: CompanyService,
  ) {}
  @Get()
  async list(@Headers('authorization') auth: string) {
    return this.companies.list(await this.core.actor(auth));
  }
  @Post()
  async create(@Headers('authorization') auth: string, @Body() body: unknown) {
    return this.companies.create(await this.core.actor(auth), body);
  }
  @Get(':companyId')
  async get(
    @Headers('authorization') auth: string,
    @Param('companyId') companyId: string,
  ) {
    const actor = await this.core.actor(auth);
    return this.companies.get(actor, companyId);
  }
  @Patch(':companyId')
  async update(
    @Headers('authorization') auth: string,
    @Param('companyId') companyId: string,
    @Body() body: unknown,
  ) {
    const actor = await this.core.actor(auth);
    return this.companies.update(actor, companyId, body);
  }
}

@Controller('owners')
export class OwnerController {
  constructor(
    private readonly core: CoreService,
    private readonly companies: CompanyService,
  ) {}

  @Get()
  async list(@Headers('authorization') auth: string) {
    return this.companies.listOwners(await this.core.actor(auth));
  }

  @Get(':ownerId')
  async get(
    @Headers('authorization') auth: string,
    @Param('ownerId') ownerId: string,
  ) {
    return this.companies.getOwner(await this.core.actor(auth), ownerId);
  }

  @Patch(':ownerId')
  async update(
    @Headers('authorization') auth: string,
    @Param('ownerId') ownerId: string,
    @Body() body: unknown,
  ) {
    return this.companies.updateOwner(
      await this.core.actor(auth),
      ownerId,
      body,
    );
  }

  @Post()
  async create(@Headers('authorization') auth: string, @Body() body: unknown) {
    return this.companies.addOwner(await this.core.actor(auth), body);
  }
}
