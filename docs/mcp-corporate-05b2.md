# Fase 05B.2 · Roteiro supervisionado

## Preparação local

O roteiro reutiliza o cliente de catálogos e o cofre AES-256-GCM da Master Agenda. Ele roda em um processo interativo separado do aplicativo web. A prova de vínculo à sessão do navegador fica em cookie local HttpOnly, associado ao state descartável e ao PKCE S256. Nenhum usuário corporativo é criado ou alterado na Master Agenda. O callback segue o padrão já comprovado no protótipo, http://127.0.0.1:<porta dinâmica>/callback, e só escuta em loopback. O registro deve confirmar a URI exata, em modo de cliente público e com grant de código de autorização.

O transporte permite somente os três destinos literais previamente identificados para registro, troca de código e MCP. A validação TLS é explícita, e os endereços de loopback, rede privada, intervalos especiais e redirecionamentos são rejeitados antes de reencaminhar qualquer credencial. A execução exige terminal interativo, parâmetro supervisionado e confirmação de registro. O cliente MCP aceita somente operações de protocolo. O runner não tem comandos de ferramentas, renovação, revogação ou publicação.

As duas confirmações são independentes. Primeiro, João aprova o registro de **Master Agenda - Homologação corporativa MCP**. Depois, o responsável corporativo entra pelo navegador que já usa e para na tela oficial de consentimento. Conferem juntos cliente, companhia **210917**, modalidade **Somente leitura** e permissões apresentadas. Só após a segunda autorização João conclui o consentimento. Uma tela com escopo incompatível, outro destino, exigência de callback público ou erro de validação encerra a tentativa. A troca exige emissor confirmado no retorno. O roteiro não repete automaticamente nenhuma requisição de registro ou token.

Um consentimento confirmado por João é evidência humana. O roteiro só rótula metadados do endpoint de token como disponíveis quando retornados e não presume que company_admin ou a composição do catálogo provem Somente leitura. Qualquer declaração explícita incompatível com 210917 ou leitura é recusada. A listagem autorizada nesta fase é experimental, sem habilitação para processamento comercial. Permissões efetivas e isolamento continuam pendentes.

## Evidências e encerramento

A comparação com os 64 itens da Missão 07 usa nome, impressão digital canônica dos schemas de entrada e saída e a anotação readOnlyHint. O resumo inclui versão, páginas, resultado do encerramento da sessão, mudanças de catálogo e nomes relevantes a atribuição, eventos e departamentos. O roteiro não imprime a resposta do fornecedor nem escreve tokens, segredo, código ou callbacks com query. Se a listagem precisar de renovação ou o fornecedor devolver informação pessoal fora do metadado esperado, interromper antes de avançar.

O cofre desta execução é criptografado e temporário em memória, com chave nova por execução e nenhuma persistência. Depois da listagem, o operador solicita a decisão de João sobre remoção, eventual retenção protegida separadamente autorizada e revogação, caso um procedimento oficial seja comprovado. Por desenho, queda do processo, encerramento ou expiração da espera descartam a cópia local. O roteiro não tem mecanismo de retenção entre execuções nem de revogação. Encerrar o transporte MCP e descartar o cofre local não revogam o cliente, o token ou a concessão no fornecedor.

A Fase 05B.3 depende de aprovação para estudar renovação real, comportamento de rotação, falhas e retenção. A 05C depende de fonte que ofereça isolamento verificável na origem, sem acesso a mensagens ou dados de outros departamentos, com aprovação individual das ferramentas. Captação e sincronização permanecem desativadas.

**Estado inicial desta entrega:** preparação local e testes simulados. Registro experimental, autenticação, evidência corporativa desta execução e comparação do catálogo real aguardam as confirmações.
