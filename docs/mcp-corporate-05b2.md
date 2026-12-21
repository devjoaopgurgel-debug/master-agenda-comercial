# Fase 05B.2 · Roteiro supervisionado

## Preparação local

O roteiro reutiliza o cliente de catálogos e o cofre AES-256-GCM da Master Agenda. Ele roda em um processo interativo separado do aplicativo web. A prova de vínculo à sessão do navegador fica em cookie local HttpOnly, associado ao state descartável e ao PKCE S256. Nenhum usuário corporativo é criado ou alterado na Master Agenda. O callback segue o padrão já comprovado no protótipo, http://127.0.0.1:<porta dinâmica>/callback, e só escuta em loopback. O registro deve confirmar a URI exata, em modo de cliente público e com grant de código de autorização.

O transporte permite somente os três destinos literais previamente identificados para registro, troca de código e MCP. A validação TLS é explícita, e os endereços de loopback, rede privada, intervalos especiais e redirecionamentos são rejeitados antes de reencaminhar qualquer credencial. A execução exige terminal interativo, parâmetro supervisionado e confirmação de registro. O cliente MCP aceita somente operações de protocolo. O runner não tem comandos de ferramentas, renovação, revogação ou publicação.

As duas confirmações são independentes. Primeiro, João aprova o registro de **Master Agenda - Homologação corporativa MCP**. Depois, o responsável corporativo entra pelo navegador que já usa e para na tela oficial de consentimento. Conferem juntos cliente, companhia **210917**, modalidade **Somente leitura** e permissões apresentadas. Só após a segunda autorização João conclui o consentimento. Uma tela com escopo incompatível, outro destino, exigência de callback público ou erro de validação encerra a tentativa. A troca exige emissor confirmado no retorno. O roteiro não repete automaticamente nenhuma requisição de registro ou token.

Um consentimento confirmado por João é evidência humana. O roteiro só rótula metadados do endpoint de token como disponíveis quando retornados e não presume que company_admin ou a composição do catálogo provem Somente leitura. Qualquer declaração explícita incompatível com 210917 ou leitura é recusada. A listagem autorizada nesta fase é experimental, sem habilitação para processamento comercial. Permissões efetivas e isolamento continuam pendentes.

## Evidências e encerramento

A comparação com os 64 itens da Missão 07 usa nome, impressão digital canônica dos schemas de entrada e saída e a anotação readOnlyHint. O resumo inclui versão, páginas, resultado do encerramento da sessão, mudanças de catálogo e nomes relevantes a atribuição, eventos e departamentos. O roteiro não imprime a resposta do fornecedor nem escreve tokens, segredo, código ou callbacks com query. Se a listagem precisar de renovação ou o fornecedor devolver informação pessoal fora do metadado esperado, interromper antes de avançar.

O cofre desta execução é criptografado e temporário em memória, com chave nova por execução e nenhuma persistência. Depois da listagem, o operador solicita a decisão de João sobre remoção, eventual retenção protegida separadamente autorizada e revogação, caso um procedimento oficial seja comprovado. Por desenho, queda do processo, encerramento ou expiração da espera descartam a cópia local. O roteiro não tem mecanismo de retenção entre execuções nem de revogação. Encerrar o transporte MCP e descartar o cofre local não revogam o cliente, o token ou a concessão no fornecedor.

A Fase 05B.3 depende de aprovação para estudar renovação real, comportamento de rotação, falhas e retenção. A 05C depende de homologação da exclusividade por responsável e do isolamento interno dos dados, com aprovação individual das ferramentas mínimas e descarte dos dados fora do Comercial. Captação e sincronização permanecem desativadas.

## Continuidade da fase 05B.2

A tentativa anterior terminou em “registro experimental”, antes de “Registro aceito” e antes do consentimento. O diagnóstico antigo não distinguia DNS, transporte, HTTP e validação local. O registro pode ter sido criado mesmo sem confirmação local. O protótipo bem-sucedido solicitava também refresh_token e aceitava a ausência de token_endpoint_auth_method. O roteiro atual pede apenas authorization_code e exige confirmação do cliente público e do callback literal. Essas diferenças são hipóteses, sem evidência de que tenham causado a interrupção.

O roteiro agora emite categorias fixas para DNS, destino bloqueado, prazo, transporte, redirecionamento, HTTP, formato/leitura/JSON e validação do registro ou callback. Quando disponível, informa apenas o status HTTP. O roteiro mantém a validação estrita e a tentativa única. Confirme com o suporte a existência do cliente anterior pelo nome antes de qualquer novo registro autorizado.

A simulação de get_subscriber reproduz os campos relevantes do esquema da Missão 07. A reconciliação aceita o UUID de uma demanda vinculada à companhia 210917 no banco de testes em memória. O identificador do contato vem da demanda. A saída projetada é id, assigned_to.id, is_case_opened e case_close_reason_id. O motivo está disponível na projeção e fica fora do histórico atual. Omissão de assigned_to deixa o responsável anterior intacto. Null indica ausência de responsável. Um setor distinto exige classificação explícita da simulação. Um identificador sem vínculo local permanece desconhecido.

O estado e o histórico são atualizados juntos. O horário local de detecção fica em observed_at. occurred_at e a autoria da transferência permanecem vazios. Uma observação repetida não cria evento novo. O serviço recusa a associação quando duas demandas dividem o mesmo contato, pois o esquema não identifica de forma inequívoca o ciclo de atendimento. A comparação de versões impede sobrescrever um estado atualizado durante a consulta. Sem data de atualização da origem, o teste cobre ordenação local e não comprova a atualidade do retorno do fornecedor.

A execução real de ferramentas, a captação e a sincronização continuam desativadas. Depois da verificação do cliente OAuth e da autorização supervisionada, a homologação de get_subscriber depende de autorização própria, evidência das permissões efetivas da companhia, exclusividade por responsável e filtragem interna, semântica de responsável/status, identidade do ciclo e cotas. O esquema permite receber campos pessoais além da projeção. O descarte local desses campos não comprova isolamento na origem.

## Atualização operacional da fase 20.4

João Pedro confirmou a exclusividade comercial de Georgiana e dos vendedores e a inexistência de departamentos cadastrados. A prova em preparação usa ID de responsável e confirmação administrativa. O consentimento de leitura possui abrangência sobre toda a empresa. As condições de homologação e bloqueio estão em [Fase 20.4](mcp-fase-20-4.md). A confirmação de limpeza dos registros OAuth anteriores e autorização explícita para nova conexão continuam pendentes.
